using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using Impostor.Api.Games;
using Microsoft.Extensions.Logging;

namespace GameNight.Relay;

/// <summary>
/// Turns game events into JSON envelopes and sends them on from a background task: to the receiver, or to IoT
/// Hub as the game's own device. Impostor calls listeners from inside its packet handlers, so nothing here may
/// block: Emit only enqueues, and a full queue drops the oldest event rather than stalling the game. A dropped
/// event shows up as a gap in <c>seq</c>.
/// </summary>
public sealed class EventSink : IAsyncDisposable
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly Channel<string> _queue = Channel.CreateBounded<string>(
        new BoundedChannelOptions(1024) { FullMode = BoundedChannelFullMode.DropOldest });

    private readonly CancellationTokenSource _cts = new();
    private readonly Func<string, CancellationToken, Task> _send;
    private readonly IDisposable _owned;
    private readonly ILogger _logger;
    private readonly Task _drain;
    private long _seq;

    private EventSink(Func<string, CancellationToken, Task> send, IDisposable owned, ILogger logger)
    {
        _send = send;
        _owned = owned;
        _logger = logger;
        _drain = Task.Run(DrainAsync);
    }

    /// <summary>Posts each envelope to the home receiver once, as before, and warns if it isn't taken.</summary>
    public static EventSink ToReceiver(string url, ILogger logger)
    {
        var http = new HttpClient { Timeout = TimeSpan.FromSeconds(5) };
        return new EventSink(
            async (json, cancellationToken) =>
            {
                try
                {
                    using var content = new StringContent(json, Encoding.UTF8, "application/json");
                    using var response = await http.PostAsync(url, content, cancellationToken);
                    if (!response.IsSuccessStatusCode)
                    {
                        logger.LogWarning("Receiver returned {Status} from {Url}", (int)response.StatusCode, url);
                    }
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    throw;
                }
                catch (Exception ex)
                {
                    logger.LogWarning("Failed to post event to {Url}: {Message}", url, ex.Message);
                }
            },
            http,
            logger);
    }

    /// <summary>Sends each envelope to IoT Hub as the game's device, with IotHubSender's retries.</summary>
    public static EventSink ToIotHub(IotHubConnection connection, ILogger logger)
    {
        var sender = new IotHubSender(connection, logger);
        return new EventSink((json, cancellationToken) => sender.SendAsync(json, cancellationToken), sender, logger);
    }

    /// <summary>The game message format (README, "Message formats"): <c>{src, ts, seq, game, type, data}</c>.</summary>
    public static string Envelope(DateTimeOffset ts, long seq, string game, string type, object? data) =>
        JsonSerializer.Serialize(
            new
            {
                Src = "game",
                Ts = ts,
                Seq = seq,
                Game = game,
                Type = type,
                Data = data,
            },
            Json);

    public void Emit(string type, IGame game, object? data = null) =>
        _queue.Writer.TryWrite(Envelope(DateTimeOffset.UtcNow, Interlocked.Increment(ref _seq), game.Code.Code, type, data));

    private async Task DrainAsync()
    {
        await foreach (var json in _queue.Reader.ReadAllAsync(_cts.Token))
        {
            try
            {
                await _send(json, _cts.Token);
            }
            catch (OperationCanceledException) when (_cts.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("Failed to send a game event: {Message}", ex.GetType().Name);
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        _queue.Writer.TryComplete();
        _cts.CancelAfter(TimeSpan.FromSeconds(2));
        try
        {
            await _drain;
        }
        catch (OperationCanceledException)
        {
        }

        _cts.Dispose();
        _owned.Dispose();
    }
}
