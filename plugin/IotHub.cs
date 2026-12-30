using System.Net;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Logging;

namespace GameNight.Relay;

/// <summary>
/// One IoT Hub device's connection string, as OpenX's Connection Info shows it:
/// <c>HostName=…;DeviceId=…;SharedAccessKey=…</c>. Its ToString never prints the key.
/// </summary>
public sealed class IotHubConnection
{
    private IotHubConnection(string hostName, string deviceId, string sharedAccessKey)
    {
        HostName = hostName;
        DeviceId = deviceId;
        SharedAccessKey = sharedAccessKey;
    }

    public string HostName { get; }

    public string DeviceId { get; }

    public string SharedAccessKey { get; }

    public static IotHubConnection Parse(string connectionString)
    {
        var parts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var part in connectionString.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            // The key is base64 and can end in '=', so split on the first '=' only.
            var i = part.IndexOf('=');
            if (i > 0)
            {
                parts[part[..i].Trim()] = part[(i + 1)..].Trim();
            }
        }

        if (!parts.TryGetValue("HostName", out var host) || host.Length == 0
            || !parts.TryGetValue("DeviceId", out var device) || device.Length == 0
            || !parts.TryGetValue("SharedAccessKey", out var key) || key.Length == 0)
        {
            throw new FormatException(
                "GAMENIGHT_IOT_CONNECTION isn't a device connection string: it needs HostName, DeviceId and SharedAccessKey.");
        }

        return new IotHubConnection(host, device, key);
    }

    public override string ToString() => "IotHubConnection";
}

/// <summary>IoT Hub's device-to-cloud rules over HTTPS, as the band uses them (band/FIRMWARE.md).</summary>
public static class IotHub
{
    public const string ApiVersion = "2020-09-30";

    public static readonly TimeSpan TokenLifetime = TimeSpan.FromHours(1);

    /// <summary>
    /// A SAS token: HMAC-SHA256, keyed with the decoded device key, over
    /// <c>{url-encoded resource}\n{expiry}</c>. The signed <c>sr</c> is exactly the one sent.
    /// </summary>
    public static string SasToken(string resourceUri, string keyBase64, long expiryUnix)
    {
        var sr = Uri.EscapeDataString(resourceUri);
        using var hmac = new HMACSHA256(Convert.FromBase64String(keyBase64));
        var sig = Convert.ToBase64String(hmac.ComputeHash(Encoding.UTF8.GetBytes($"{sr}\n{expiryUnix}")));
        return $"SharedAccessSignature sr={sr}&sig={Uri.EscapeDataString(sig)}&se={expiryUnix}";
    }

    /// <summary>Worth another try: throttled (429) or the hub's own failure (5xx). A 401 is handled apart.</summary>
    public static bool IsRetryable(HttpStatusCode status) =>
        status == HttpStatusCode.TooManyRequests || (int)status >= 500;
}

/// <summary>
/// Posts one JSON message at a time to IoT Hub as this device. It mints its own one-hour token and renews it at
/// 80%. It retries a message at most three times, after 0.5 s, 1 s and 2 s plus jitter, on network errors, 429
/// and 5xx; a 401 mints a fresh token once. Then it logs a warning and moves on. Nothing it logs names the hub,
/// the device or the key.
/// </summary>
public sealed class IotHubSender : IDisposable
{
    private static readonly TimeSpan[] Backoff =
        { TimeSpan.FromMilliseconds(500), TimeSpan.FromSeconds(1), TimeSpan.FromSeconds(2) };

    private readonly IotHubConnection _connection;
    private readonly ILogger _logger;
    private readonly HttpClient _http;
    private readonly Func<DateTimeOffset> _now;
    private readonly Func<TimeSpan, CancellationToken, Task> _delay;
    private readonly string _url;
    private readonly string _resource;
    private string? _token;
    private DateTimeOffset _renewAt;

    public IotHubSender(
        IotHubConnection connection,
        ILogger logger,
        HttpMessageHandler? handler = null,
        Func<DateTimeOffset>? now = null,
        Func<TimeSpan, CancellationToken, Task>? delay = null)
    {
        _connection = connection;
        _logger = logger;
        _http = handler is null ? new HttpClient() : new HttpClient(handler);
        _http.Timeout = TimeSpan.FromSeconds(10);
        _now = now ?? (() => DateTimeOffset.UtcNow);
        _delay = delay ?? Task.Delay;
        _resource = $"{connection.HostName}/devices/{connection.DeviceId}";
        _url = $"https://{connection.HostName}/devices/{Uri.EscapeDataString(connection.DeviceId)}/messages/events?api-version={IotHub.ApiVersion}";
    }

    /// <summary>How many tokens have been minted, for the tests.</summary>
    public int TokensMinted { get; private set; }

    /// <summary>Sends one message. True if IoT Hub took it.</summary>
    public async Task<bool> SendAsync(string json, CancellationToken cancellationToken)
    {
        // One message ID for every attempt, so a retried message can be told apart by its MessageID.
        var messageId = Guid.NewGuid().ToString("N");
        var reminted = false;
        var retries = 0;
        while (true)
        {
            string why;
            try
            {
                using var request = NewRequest(json, messageId);
                using var response = await _http.SendAsync(request, cancellationToken);
                if (response.IsSuccessStatusCode)
                {
                    return true;
                }

                if (response.StatusCode == HttpStatusCode.Unauthorized && !reminted)
                {
                    reminted = true;
                    _token = null;
                    continue;
                }

                why = $"IoT Hub returned {(int)response.StatusCode}";
                if (!IotHub.IsRetryable(response.StatusCode))
                {
                    _logger.LogWarning("Dropped a game event: {Why}", why);
                    return false;
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                why = Hide(ex.Message);
            }

            if (retries == Backoff.Length)
            {
                _logger.LogWarning("Dropped a game event after {Retries} retries: {Why}", retries, why);
                return false;
            }

            await _delay(Backoff[retries++] + TimeSpan.FromMilliseconds(Random.Shared.Next(0, 250)), cancellationToken);
        }
    }

    private HttpRequestMessage NewRequest(string json, string messageId)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, _url)
        {
            Content = new StringContent(json, Encoding.UTF8, "application/json"),
        };
        request.Headers.TryAddWithoutValidation("Authorization", Token());
        // So OpenX's data store reads the body as JSON: the HTTPS form of the band's $.ct and $.ce.
        request.Headers.TryAddWithoutValidation("iothub-contenttype", "application/json");
        request.Headers.TryAddWithoutValidation("iothub-contentencoding", "utf-8");
        request.Headers.TryAddWithoutValidation("iothub-messageid", messageId);
        return request;
    }

    private string Token()
    {
        var now = _now();
        if (_token is null || now >= _renewAt)
        {
            _token = IotHub.SasToken(_resource, _connection.SharedAccessKey, (now + IotHub.TokenLifetime).ToUnixTimeSeconds());
            _renewAt = now + (IotHub.TokenLifetime * 0.8);
            TokensMinted++;
        }

        return _token;
    }

    // Network errors name the host they tried; the hub and the device stay out of the logs.
    private string Hide(string text) =>
        text.Replace(_connection.HostName, "<hub>", StringComparison.OrdinalIgnoreCase)
            .Replace(_connection.DeviceId, "<device>", StringComparison.OrdinalIgnoreCase);

    public void Dispose() => _http.Dispose();
}
