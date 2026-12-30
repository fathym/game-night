using Impostor.Api.Events.Managers;
using Impostor.Api.Plugins;
using Microsoft.Extensions.Logging;

namespace GameNight.Relay;

/// <summary>
/// Entry point Impostor discovers in plugins/. Wires one event listener to one sink;
/// everything interesting happens in the workbench (fAI / OpenX), not on this server.
/// </summary>
[ImpostorPlugin("dev.ttrichar.gamenight")]
public class RelayPlugin : PluginBase
{
    private const string DefaultUrl = "http://receiver:8420/events";

    private readonly ILogger<RelayPlugin> _logger;
    private readonly IEventManager _eventManager;
    private EventSink? _sink;
    private IDisposable? _unregister;

    public RelayPlugin(ILogger<RelayPlugin> logger, IEventManager eventManager)
    {
        _logger = logger;
        _eventManager = eventManager;
    }

    public override ValueTask EnableAsync()
    {
        // OpenX when the game's device connection string is set (openx/README.md, Step 5); the receiver otherwise.
        var connection = Environment.GetEnvironmentVariable("GAMENIGHT_IOT_CONNECTION");
        if (!string.IsNullOrWhiteSpace(connection))
        {
            try
            {
                _sink = EventSink.ToIotHub(IotHubConnection.Parse(connection), _logger);
            }
            catch (FormatException ex)
            {
                _logger.LogError("GameNight Relay not enabled: {Message}", ex.Message);
                return default;
            }

            _logger.LogInformation("GameNight Relay enabled, sending to IoT Hub");
        }
        else
        {
            var url = Environment.GetEnvironmentVariable("GAMENIGHT_URL") ?? DefaultUrl;
            _sink = EventSink.ToReceiver(url, _logger);
            _logger.LogInformation("GameNight Relay enabled, posting to {Url}", url);
        }

        _unregister = _eventManager.RegisterListener(new GameEventListener(_sink));
        return default;
    }

    public override async ValueTask DisableAsync()
    {
        _unregister?.Dispose();
        if (_sink is not null)
        {
            await _sink.DisposeAsync();
        }

        _logger.LogInformation("GameNight Relay disabled");
    }
}
