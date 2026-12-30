using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GameNight.Relay;
using Microsoft.Extensions.Logging;
using Xunit;

namespace GameNight.Relay.Tests;

public class IotHubTests
{
    // Made up for these tests: not a real hub, device or key.
    private const string Host = "hub.example.test";
    private const string Device = "device-1";
    private static readonly string Key = Convert.ToBase64String(Encoding.UTF8.GetBytes("not-a-real-key-only-for-tests"));
    private static readonly string Conn = $"HostName={Host};DeviceId={Device};SharedAccessKey={Key}";
    private static readonly DateTimeOffset Noon = new(2026, 12, 29, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public void TheTokenSignsTheDocumentedString()
    {
        const long expiry = 1767225600;
        var token = IotHub.SasToken($"{Host}/devices/{Device}", Key, expiry);

        // Computed here from IoT Hub's documented string-to-sign: "{url-encoded resource}\n{expiry}".
        const string sr = "hub.example.test%2Fdevices%2Fdevice-1";
        using var hmac = new HMACSHA256(Convert.FromBase64String(Key));
        var sig = Convert.ToBase64String(hmac.ComputeHash(Encoding.UTF8.GetBytes(sr + "\n" + expiry)));
        Assert.Equal($"SharedAccessSignature sr={sr}&sig={WebUtility.UrlEncode(sig)}&se={expiry}", token);
    }

    [Fact]
    public void AConnectionStringParsesAndKeepsTheKeysPadding()
    {
        var c = IotHubConnection.Parse($" HostName={Host} ; DeviceId={Device};SharedAccessKey={Key} ");
        Assert.Equal(Host, c.HostName);
        Assert.Equal(Device, c.DeviceId);
        Assert.Equal(Key, c.SharedAccessKey);
        Assert.EndsWith("=", c.SharedAccessKey);
        Assert.DoesNotContain(Key, c.ToString());
    }

    [Fact]
    public void ABadConnectionStringIsRefusedWithoutEchoingIt()
    {
        var ex = Assert.Throws<FormatException>(() => IotHubConnection.Parse($"HostName={Host};SharedAccessKey={Key}"));
        Assert.DoesNotContain(Key, ex.Message);
        Assert.DoesNotContain(Host, ex.Message);
    }

    [Theory]
    [InlineData(429, true)]
    [InlineData(500, true)]
    [InlineData(503, true)]
    [InlineData(400, false)]
    [InlineData(401, false)]
    [InlineData(403, false)]
    [InlineData(404, false)]
    public void OnlyThrottlingAndServerErrorsAreRetried(int status, bool retried) =>
        Assert.Equal(retried, IotHub.IsRetryable((HttpStatusCode)status));

    [Fact]
    public async Task AMessageGoesToTheDevicesEventsWithItsHeaders()
    {
        var hub = new FakeHub(HttpStatusCode.NoContent);
        using var sender = NewSender(hub);

        Assert.True(await sender.SendAsync("{\"src\":\"game\"}", CancellationToken.None));

        var sent = Assert.Single(hub.Seen);
        Assert.Equal("POST", sent.Method);
        Assert.Equal($"https://{Host}/devices/{Device}/messages/events?api-version=2020-09-30", sent.Url);
        Assert.StartsWith("SharedAccessSignature sr=hub.example.test%2Fdevices%2Fdevice-1&sig=", sent.Headers["Authorization"]);
        Assert.Equal("application/json", sent.Headers["iothub-contenttype"]);
        Assert.Equal("utf-8", sent.Headers["iothub-contentencoding"]);
        Assert.False(string.IsNullOrEmpty(sent.Headers["iothub-messageid"]));
        Assert.StartsWith("application/json", sent.ContentType);
        Assert.Equal("{\"src\":\"game\"}", sent.Body);
    }

    [Fact]
    public async Task A401MintsANewTokenOnce()
    {
        var hub = new FakeHub(HttpStatusCode.Unauthorized, HttpStatusCode.NoContent);
        using var sender = NewSender(hub);

        Assert.True(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Equal(2, hub.Seen.Count);
        Assert.Equal(2, sender.TokensMinted);
    }

    [Fact]
    public async Task ASecond401GivesUp()
    {
        var hub = new FakeHub(HttpStatusCode.Unauthorized, HttpStatusCode.Unauthorized, HttpStatusCode.NoContent);
        using var sender = NewSender(hub);

        Assert.False(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Equal(2, hub.Seen.Count);
    }

    [Fact]
    public async Task ServerErrorsAreRetriedWithTheSameMessageId()
    {
        var hub = new FakeHub(HttpStatusCode.InternalServerError, HttpStatusCode.ServiceUnavailable, HttpStatusCode.NoContent);
        using var sender = NewSender(hub);

        Assert.True(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Equal(3, hub.Seen.Count);
        Assert.Single(hub.Seen.Select(s => s.Headers["iothub-messageid"]).Distinct());
    }

    [Fact]
    public async Task ItGivesUpAfterThreeRetries()
    {
        var hub = new FakeHub(Enumerable.Repeat(HttpStatusCode.TooManyRequests, 10).ToArray());
        using var sender = NewSender(hub);

        Assert.False(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Equal(4, hub.Seen.Count);
    }

    [Fact]
    public async Task OtherClientErrorsAreNotRetried()
    {
        var hub = new FakeHub(HttpStatusCode.BadRequest, HttpStatusCode.NoContent);
        using var sender = NewSender(hub);

        Assert.False(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Single(hub.Seen);
    }

    [Fact]
    public async Task NetworkErrorsAreRetriedAndLoggedWithoutTheHubOrDevice()
    {
        var hub = new FakeHub(new HttpRequestException($"No such host is known. ({Host}:443) for {Device}"));
        var log = new ListLogger();
        using var sender = NewSender(hub, log);

        Assert.False(await sender.SendAsync("{}", CancellationToken.None));
        Assert.Equal(4, hub.Seen.Count);
        var warning = Assert.Single(log.Lines);
        Assert.DoesNotContain(Host, warning);
        Assert.DoesNotContain(Device, warning);
        Assert.Contains("<hub>", warning);
    }

    [Fact]
    public async Task TheTokenIsReusedThenRenewedAtEightyPercent()
    {
        var now = Noon;
        var hub = new FakeHub(Enumerable.Repeat(HttpStatusCode.NoContent, 3).ToArray());
        using var sender = new IotHubSender(IotHubConnection.Parse(Conn), new ListLogger(), hub, () => now, NoDelay);

        await sender.SendAsync("{}", CancellationToken.None);
        now = Noon.AddMinutes(47);
        await sender.SendAsync("{}", CancellationToken.None);
        Assert.Equal(1, sender.TokensMinted);
        now = Noon.AddMinutes(48);
        await sender.SendAsync("{}", CancellationToken.None);
        Assert.Equal(2, sender.TokensMinted);
        Assert.NotEqual(hub.Seen[0].Headers["Authorization"], hub.Seen[2].Headers["Authorization"]);
    }

    [Fact]
    public void TheEnvelopeNamesItsSenderFirst()
    {
        var json = EventSink.Envelope(Noon, 7, "ABCDEF", "meeting.called", new { Trigger = "button" });
        Assert.StartsWith("{\"src\":\"game\",", json);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        Assert.Equal(7, root.GetProperty("seq").GetInt64());
        Assert.Equal("ABCDEF", root.GetProperty("game").GetString());
        Assert.Equal("meeting.called", root.GetProperty("type").GetString());
        Assert.Equal("button", root.GetProperty("data").GetProperty("trigger").GetString());
    }

    private static Task NoDelay(TimeSpan _, CancellationToken __) => Task.CompletedTask;

    private static IotHubSender NewSender(FakeHub hub, ILogger? log = null) =>
        new(IotHubConnection.Parse(Conn), log ?? new ListLogger(), hub, () => Noon, NoDelay);

    private sealed record Sent(string Method, string Url, Dictionary<string, string> Headers, string? ContentType, string Body);

    /// <summary>Answers each request with the next scripted status, or throws the scripted error.</summary>
    private sealed class FakeHub : HttpMessageHandler
    {
        private readonly Queue<HttpStatusCode> _statuses = new();
        private readonly Exception? _error;

        public FakeHub(params HttpStatusCode[] statuses)
        {
            foreach (var s in statuses)
            {
                _statuses.Enqueue(s);
            }
        }

        public FakeHub(Exception error) => _error = error;

        public List<Sent> Seen { get; } = new();

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Seen.Add(new Sent(
                request.Method.Method,
                request.RequestUri!.ToString(),
                request.Headers.ToDictionary(h => h.Key, h => string.Join(",", h.Value)),
                request.Content?.Headers.ContentType?.ToString(),
                request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken)));
            if (_error is not null)
            {
                throw _error;
            }

            return new HttpResponseMessage(_statuses.Dequeue());
        }
    }

    private sealed class ListLogger : ILogger
    {
        public List<string> Lines { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Lines.Add(formatter(state, exception));
    }
}
