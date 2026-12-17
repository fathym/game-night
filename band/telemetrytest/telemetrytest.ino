// Telemetry test sketch for the game-night band. It sends one band's readings to that band's own Data Connection in
// game night's OpenX workspace, over MQTT, with a token the band makes from its key. It is not the firmware in
// ../FIRMWARE.md: it has no setup hotspot, no device twin and no recording control, and it holds only about 30 s of
// messages through a dropped connection. It sends nothing from the game. Its sensor reads are the bring-up sketch's
// (../bringup).
//
// Setup, once, in the Arduino IDE, as for the bring-up sketch:
//   1. Tools > Board > Boards Manager: install "esp32" by Espressif Systems (compiled with 3.3.12).
//   2. Tools > Board > esp32: choose XIAO_ESP32C6. Leave "USB CDC On Boot" enabled.
//
// Never wear a band while USB is plugged in. On USB it sends its status only.
//
// Settings, on USB, in the Serial Monitor at 115200 baud with "Newline" (../BRINGUP.md, section 6). The band keeps
// them, and never prints the Wi-Fi password, the connection string or its key:
//   band B01                   the band ID printed on the band
//   wifi <network name>        then the network's password on the next line. 2.4 GHz networks only.
//   conn <connection string>   the band's Device ConnStr (primary) from OpenX, all of it
//   show                       what is set. The device ID shows only its last 4 characters.
//   restart                    start again, to use changed settings
//
// The LED: solid for 2 s while starting. A fast blink while it isn't connected. One blink every 3 s when connected on
// USB, two when connected on the cell and sending readings, three when the battery is low. Off when switched off, or
// asleep after the battery ran out: switch it off, charge it, and switch it on again.
//
// Switch the band off after a test: the hub counts every message.

#include <Preferences.h>
#include <WiFi.h>
#include <Wire.h>
#include <algorithm>
#include <atomic>
#include <driver/gpio.h>
#include <esp_sleep.h>
#include <esp_sntp.h>
#include <esp_timer.h>
#include <mbedtls/base64.h>
#include <mbedtls/md.h>
#include <mqtt_client.h>
#include <sys/time.h>

#if !ARDUINO_USB_CDC_ON_BOOT
#error "Enable Tools > USB CDC On Boot. The other serial port uses the status LED's pin."
#endif

const char FW[] = "telemetrytest";

// PLUG_DET selects the electrodes: low is the wrist, and released (R8 takes it high) is the finger lead. It is never
// driven high. These bands read the lead only, with their wrist contacts taped over.
const uint8_t PPG_INT = D0, IMU_INT = D1, VLED_EN = D2, VBUS_DIV = D3, STATUS_LED = D6, PLUG_DET = D8,
              ADC_RDY = D9, GAUGE_ALRT = D10;
const uint8_t GAUGE = 0x36, ADS = 0x48, TMP = 0x49, PPG = 0x57, IMU = 0x6A;

const int64_t SECOND = 1000000;              // band time is in microseconds
const int TOKEN_SECONDS = 3600;              // ../FIRMWARE.md: a one-hour token, renewed at 80% of its life
const int REFRESH_MS = TOKEN_SECONDS * 800;  // 48 minutes
const float LOW_PERCENT = 15, EMPTY_PERCENT = 5, EMPTY_VOLTS = 3.50;

// IoT Hub's trust roots, as ../FIRMWARE.md names them: DigiCert Global Root G2 (SHA-1
// DF3C24F9BFD666761B268073FE06D1CC8D4F82A4) and Microsoft RSA Root Certificate Authority 2017 (SHA-1
// 73A5E64A3BFF8316FF0EDCCC618A906E4EAE4D74). Public certificates, not secrets.
const char ROOTS[] = R"(-----BEGIN CERTIFICATE-----
MIIDjjCCAnagAwIBAgIQAzrx5qcRqaC7KGSxHQn65TANBgkqhkiG9w0BAQsFADBh
MQswCQYDVQQGEwJVUzEVMBMGA1UEChMMRGlnaUNlcnQgSW5jMRkwFwYDVQQLExB3
d3cuZGlnaWNlcnQuY29tMSAwHgYDVQQDExdEaWdpQ2VydCBHbG9iYWwgUm9vdCBH
MjAeFw0xMzA4MDExMjAwMDBaFw0zODAxMTUxMjAwMDBaMGExCzAJBgNVBAYTAlVT
MRUwEwYDVQQKEwxEaWdpQ2VydCBJbmMxGTAXBgNVBAsTEHd3dy5kaWdpY2VydC5j
b20xIDAeBgNVBAMTF0RpZ2lDZXJ0IEdsb2JhbCBSb290IEcyMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAuzfNNNx7a8myaJCtSnX/RrohCgiN9RlUyfuI
2/Ou8jqJkTx65qsGGmvPrC3oXgkkRLpimn7Wo6h+4FR1IAWsULecYxpsMNzaHxmx
1x7e/dfgy5SDN67sH0NO3Xss0r0upS/kqbitOtSZpLYl6ZtrAGCSYP9PIUkY92eQ
q2EGnI/yuum06ZIya7XzV+hdG82MHauVBJVJ8zUtluNJbd134/tJS7SsVQepj5Wz
tCO7TG1F8PapspUwtP1MVYwnSlcUfIKdzXOS0xZKBgyMUNGPHgm+F6HmIcr9g+UQ
vIOlCsRnKPZzFBQ9RnbDhxSJITRNrw9FDKZJobq7nMWxM4MphQIDAQABo0IwQDAP
BgNVHRMBAf8EBTADAQH/MA4GA1UdDwEB/wQEAwIBhjAdBgNVHQ4EFgQUTiJUIBiV
5uNu5g/6+rkS7QYXjzkwDQYJKoZIhvcNAQELBQADggEBAGBnKJRvDkhj6zHd6mcY
1Yl9PMWLSn/pvtsrF9+wX3N3KjITOYFnQoQj8kVnNeyIv/iPsGEMNKSuIEyExtv4
NeF22d+mQrvHRAiGfzZ0JFrabA0UWTW98kndth/Jsw1HKj2ZL7tcu7XUIOGZX1NG
Fdtom/DzMNU+MeKNhJ7jitralj41E6Vf8PlwUHBHQRFXGU7Aj64GxJUTFy8bJZ91
8rGOmaFvE7FBcf6IKshPECBV1/MUReXgRPTqh5Uykw7+U0b6LJ3/iyK5S9kJRaTe
pLiaWN0bfVKfjllDiIGknibVb63dDcY3fe0Dkhvld1927jyNxF1WW6LZZm6zNTfl
MrY=
-----END CERTIFICATE-----
-----BEGIN CERTIFICATE-----
MIIFqDCCA5CgAwIBAgIQHtOXCV/YtLNHcB6qvn9FszANBgkqhkiG9w0BAQwFADBl
MQswCQYDVQQGEwJVUzEeMBwGA1UEChMVTWljcm9zb2Z0IENvcnBvcmF0aW9uMTYw
NAYDVQQDEy1NaWNyb3NvZnQgUlNBIFJvb3QgQ2VydGlmaWNhdGUgQXV0aG9yaXR5
IDIwMTcwHhcNMTkxMjE4MjI1MTIyWhcNNDIwNzE4MjMwMDIzWjBlMQswCQYDVQQG
EwJVUzEeMBwGA1UEChMVTWljcm9zb2Z0IENvcnBvcmF0aW9uMTYwNAYDVQQDEy1N
aWNyb3NvZnQgUlNBIFJvb3QgQ2VydGlmaWNhdGUgQXV0aG9yaXR5IDIwMTcwggIi
MA0GCSqGSIb3DQEBAQUAA4ICDwAwggIKAoICAQDKW76UM4wplZEWCpW9R2LBifOZ
Nt9GkMml7Xhqb0eRaPgnZ1AzHaGm++DlQ6OEAlcBXZxIQIJTELy/xztokLaCLeX0
ZdDMbRnMlfl7rEqUrQ7eS0MdhweSE5CAg2Q1OQT85elss7YfUJQ4ZVBcF0a5toW1
HLUX6NZFndiyJrDKxHBKrmCk3bPZ7Pw71VdyvD/IybLeS2v4I2wDwAW9lcfNcztm
gGTjGqwu+UcF8ga2m3P1eDNbx6H7JyqhtJqRjJHTOoI+dkC0zVJhUXAoP8XFWvLJ
jEm7FFtNyP9nTUwSlq31/niol4fX/V4ggNyhSyL71Imtus5Hl0dVe49FyGcohJUc
aDDv70ngNXtk55iwlNpNhTs+VcQor1fznhPbRiefHqJeRIOkpcrVE7NLP8TjwuaG
YaRSMLl6IE9vDzhTyzMMEyuP1pq9KsgtsRx9S1HKR9FIJ3Jdh+vVReZIZZ2vUpC6
W6IYZVcSn2i51BVrlMRpIpj0M+Dt+VGOQVDJNE92kKz8OMHY4Xu54+OU4UZpyw4K
UGsTuqwPN1q3ErWQgR5WrlcihtnJ0tHXUeOrO8ZV/R4O03QK0dqq6mm4lyiPSMQH
+FJDOvTKVTUssKZqwJz58oHhEmrARdlns87/I6KJClTUFLkqqNfs+avNJVgyeY+Q
W5g5xAgGwax/Dj0ApQIDAQABo1QwUjAOBgNVHQ8BAf8EBAMCAYYwDwYDVR0TAQH/
BAUwAwEB/zAdBgNVHQ4EFgQUCctZf4aycI8awznjwNnpv7tNsiMwEAYJKwYBBAGC
NxUBBAMCAQAwDQYJKoZIhvcNAQEMBQADggIBAKyvPl3CEZaJjqPnktaXFbgToqZC
LgLNFgVZJ8og6Lq46BrsTaiXVq5lQ7GPAJtSzVXNUzltYkyLDVt8LkS/gxCP81OC
gMNPOsduET/m4xaRhPtthH80dK2Jp86519efhGSSvpWhrQlTM93uCupKUY5vVau6
tZRGrox/2KJQJWVggEbbMwSubLWYdFQl3JPk+ONVFT24bcMKpBLBaYVu32TxU5nh
SnUgnZUP5NbcA/FZGOhHibJXWpS2qdgXKxdJ5XbLwVaZOjex/2kskZGT4d9Mozd2
TaGf+G0eHdP67Pv0RR0Tbc/3WeUiJ3IrhvNXuzDtJE3cfVa7o7P4NHmJweDyAmH3
pvwPuxwXC65B2Xy9J6P9LjrRk5Sxcx0ki69bIImtt2dmefU6xqaWM/5TkshGsRGR
xpl/j8nWZjEgQRCHLQzWwa80mMpkg/sTV9HB8Dx6jKXB/ZUhoHHBk2dxEuqPiApp
GWSZI1b7rCoucL5mxAyE7+WL85MB+GqQk2dLsmijtWKP6T+MejteD+eMuMZ87zf9
dOLITzNy4ZQ5bb0Sr74MTnB8G2+NszKTc0QWbej09+CVgI+WXTik9KveCjCHk9hN
AHFiRSdLOkKEW39lt2c0Ui2cFmuqqNh7o0JMcccMyj6D5KbvtwEwXlGjefVwaaZB
RA+GsCyRxj3qrg+E
-----END CERTIFICATE-----
)";

// ---- State ----

Preferences store;
String bandId, wifiName, wifiPass, hub, device, key;  // what the band runs with, read at boot
uint32_t boot = 0, seq = 0;

bool onUsb = true, sensing = false, started = false, lowBattery = false;

esp_mqtt_client_handle_t mqtt = nullptr;
esp_mqtt_client_config_t mqttConfig = {};
String mqttUri, mqttUser, topic;
char token[320];
QueueHandle_t outQueue;
volatile bool hubUp = false;
volatile int backlog = 0;  // bytes in the outbox, waiting for the hub
volatile int lastRefusal = 0, lastTlsError = 0, lastSocketError = 0, wifiReason = 0;
volatile bool synced = false;     // the clock has synced at least once
volatile uint32_t lastSyncMs = 0;  // millis() at the clock's last sync
std::atomic<uint32_t> connects{ 0 }, refusals{ 0 }, transportErrors{ 0 }, dropped{ 0 };

// One stream's samples since the last data message.
struct Series {
  const char *name;
  const char *format;  // how each value is written
  bool burst;          // stamped once per FIFO read, not per sample: the first sample's time comes from dt
  int64_t firstBt = 0, lastBt = 0, prevBt = 0;
  uint16_t n = 0;
  float v[160];

  Series(const char *name, const char *format, bool burst) : name(name), format(format), burst(burst) {}

  void add(float value, int64_t bt) {
    if (n == (uint16_t)(sizeof v / sizeof v[0])) return;
    if (n == 0) firstBt = bt;
    lastBt = bt;
    v[n++] = value;
  }

  void restart(int64_t bt) {
    n = 0;
    prevBt = bt;
  }
};

Series eda("EDA:LEAD", "%.4f", false), ppg("PPG:GRN", "%.0f", true), act("ACC:ACT", "%.1f", false),
  therm("THERM", "%.2f", false);

int64_t lastPpgDrain = 0, lastThermBt = 0, actFirstBt = 0;
float ax[13], ay[13], az[13];
int actCount = 0;
float edaSum = 0;  // since the last status, for its `contact`
int edaCount = 0;

// ---- Serial ----

// Prints only while USB is plugged in: nobody can read it on the cell.
void say(const char *format, ...) __attribute__((format(printf, 1, 2)));
void say(const char *format, ...) {
  if (!onUsb) return;
  char text[200];
  va_list args;
  va_start(args, format);
  vsnprintf(text, sizeof text, format, args);
  va_end(args);
  Serial.print(text);
}

String lastFour(const String &text) {
  return text.length() > 4 ? text.substring(text.length() - 4) : text;
}

// ---- I2C (from the bring-up sketch) ----

void write8(uint8_t address, uint8_t reg, uint8_t value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(value);
  Wire.endTransmission();
}

void write16(uint8_t address, uint8_t reg, uint16_t value) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.write(value >> 8);
  Wire.write(value & 0xFF);
  Wire.endTransmission();
}

void readBytes(uint8_t address, uint8_t reg, uint8_t *bytes, uint8_t count) {
  Wire.beginTransmission(address);
  Wire.write(reg);
  Wire.endTransmission(false);
  Wire.requestFrom(address, count);
  for (uint8_t i = 0; i < count; i++) bytes[i] = Wire.read();
}

uint8_t read8(uint8_t address, uint8_t reg) {
  uint8_t value;
  readBytes(address, reg, &value, 1);
  return value;
}

uint16_t read16(uint8_t address, uint8_t reg) {
  uint8_t b[2];
  readBytes(address, reg, b, 2);
  return b[0] << 8 | b[1];
}

// ---- The cell (MAX17048) ----

float batteryPercent() {
  return read16(GAUGE, 0x04) / 256.0f;
}

float cellVolts() {
  return read16(GAUGE, 0x02) * 78.125e-6f;
}

float chargeRate() {  // % an hour
  return (int16_t)read16(GAUGE, 0x16) * 0.208f;
}

// ---- The LED ----

void updateLed() {
  uint32_t ms = millis();
  bool lit;
  if (!hubUp && !lowBattery) {
    lit = ms / 100 % 2;  // a fast blink: not connected
  } else {
    uint32_t blinks = lowBattery ? 3 : onUsb ? 1 : 2, phase = ms % 3000;
    lit = phase < blinks * 300 && phase % 300 < 100;
  }
  digitalWrite(STATUS_LED, lit ? LOW : HIGH);  // active low
}

// ---- Readings ----

// ACC:ACT, in mg: the mean distance of each sample from the half second's mean acceleration, so a turn of the wrist
// counts as well as a shake.
float movement() {
  float mx = 0, my = 0, mz = 0;
  for (int i = 0; i < 13; i++) {
    mx += ax[i];
    my += ay[i];
    mz += az[i];
  }
  mx /= 13;
  my /= 13;
  mz /= 13;
  float sum = 0;
  for (int i = 0; i < 13; i++) sum += sqrtf(sq(ax[i] - mx) + sq(ay[i] - my) + sq(az[i] - mz));
  return sum / 13;
}

// Moves every new green sample out of the pulse sensor's FIFO: the overflow counter first, then the FIFO
// (../FIRMWARE.md). The FIFO is always read out, so a count that won't clear can never stop the readings.
void drainPulse(int64_t now) {
  lastPpgDrain = now;
  bool lost = read8(PPG, 0x05);                                // OVF_COUNTER: samples lost while the FIFO was full
  uint8_t count = (read8(PPG, 0x04) - read8(PPG, 0x06)) & 31;  // write pointer minus read pointer
  bool full = lost && count == 0;                              // the two pointers meet when the FIFO is full
  if (full) count = 32;
  if (count == 0) return;
  uint8_t b[96];
  readBytes(PPG, 0x07, b, count * 3);
  if (lost) write8(PPG, 0x05, 0);
  if (full) {  // the loop was held up: these samples are older than their stamp, so drop them and start afresh
    ppg.restart(now);
    return;
  }
  for (int i = 0; i < count; i++) ppg.add((b[3 * i] & 3) << 16 | b[3 * i + 1] << 8 | b[3 * i + 2], now);
}

// Reads the motion sensor and drains the pulse sensor. Called while each ADC conversion runs.
void serviceSensors() {
  updateLed();
  if (!sensing) return;
  int64_t now = esp_timer_get_time();
  if (read8(IMU, 0x1E) & 0x01) {  // STATUS_REG: a new acceleration sample
    uint8_t raw[6];
    readBytes(IMU, 0x28, raw, 6);
    if (actCount == 0) actFirstBt = now;
    ax[actCount] = (int16_t)(raw[1] << 8 | raw[0]) * 0.122f;  // mg at 4 g
    ay[actCount] = (int16_t)(raw[3] << 8 | raw[2]) * 0.122f;
    az[actCount] = (int16_t)(raw[5] << 8 | raw[4]) * 0.122f;
    if (++actCount == 13) {  // half a second at 26 Hz
      act.add(movement(), (actFirstBt + now) / 2);
      actCount = 0;
    }
  }
  if (now - lastPpgDrain >= 20000) drainPulse(now);
}

// Averages `count` single-shot conversions of one ADC input, as the bring-up sketch does. Inputs: 0 = AIN0-AIN1 (the
// current) and 3 = AIN2-AIN3 (the excitation). Range: 2 = 2.048 V, 3 = 1.024 V.
float adcVolts(uint8_t input, uint8_t range, int count) {
  const float fullScale[] = { 6.144, 4.096, 2.048, 1.024 };
  float sum = 0;
  for (int i = 0; i < count; i++) {
    write16(ADS, 1, 0x8000 | input << 12 | range << 9 | 0x0100 | 6 << 5 | 3);  // single shot, 475 SPS
    uint32_t start = micros();
    do {
      serviceSensors();
    } while (!(read16(ADS, 1) & 0x8000) && micros() - start < 10000);
    sum += (int16_t)read16(ADS, 0);
  }
  return sum / count / 32768 * fullScale[range];
}

// One skin-conductance reading, about 0.1 s long.
void measureEda() {
  int64_t start = esp_timer_get_time();
  float amps = adcVolts(0, 2, 40) / 68000;  // 40 conversions span about 100 ms, so mains hum mostly averages out
  float volts = adcVolts(3, 3, 4);
  float skin = NAN;
  if (volts >= 0.1) {
    float g = amps / volts;
    skin = 1e6 * g / (1 - 2400 * g);  // without the 2 x 1 kOhm and the switch, as the bring-up sketch does
  }
  eda.add(skin, (start + esp_timer_get_time()) / 2);
  if (!isnan(skin)) {
    edaSum += skin;
    edaCount++;
  }
}

void readTemperature(int64_t now) {
  lastThermBt += SECOND;  // on a 1 s grid: checked only between EDA readings, `now` would push each reading later
  if (now - lastThermBt >= SECOND) lastThermBt = now;  // fallen behind: start the grid again
  therm.add((int16_t)read16(TMP, 0x00) * 0.0078125f, now);
}

void startSensing() {
  digitalWrite(VLED_EN, HIGH);  // the LED boost, on only while the pulse sensor runs
  delay(10);
  write8(PPG, 0x09, 0x40);  // reset
  delay(10);
  write8(PPG, 0x08, 0x00);  // no averaging, and the FIFO stops when full rather than rolling over
  write8(PPG, 0x0A, 0x47);  // 8192 nA range, 100 Hz, 411 us
  write8(PPG, 0x0E, 0x24);  // both green drivers, 7 mA each
  write8(PPG, 0x0F, 0x24);
  write8(PPG, 0x11, 0x03);  // slot 1 is green, the only slot
  write8(PPG, 0x09, 0x07);  // multi-LED mode
  write8(IMU, 0x10, 0x28);  // the accelerometer at 26 Hz, 4 g. The gyro stays off.
  int64_t now = esp_timer_get_time();
  for (Series *s : { &eda, &ppg, &act, &therm }) s->restart(now);
  lastPpgDrain = lastThermBt = now;
  actCount = edaCount = 0;
  edaSum = 0;
  sensing = true;
}

void stopSensing() {
  sensing = false;
  write8(PPG, 0x09, 0x80);  // shut down
  digitalWrite(VLED_EN, LOW);
  write8(IMU, 0x10, 0x00);  // the accelerometer off
}

// ---- Messages (../FIRMWARE.md, "Messages") ----

char msg[3072];
size_t used = 0;

void put(const char *format, ...) __attribute__((format(printf, 1, 2)));
void put(const char *format, ...) {
  va_list args;
  va_start(args, format);
  int n = vsnprintf(msg + used, sizeof msg - used, format, args);
  va_end(args);
  if (n > 0) used = std::min(sizeof msg - 1, used + n);
}

// UTC minus band time, in microseconds, or 0 before the clock's first sync.
int64_t utcOffset() {
  if (!synced) return 0;
  timeval now;
  gettimeofday(&now, nullptr);
  return (int64_t)now.tv_sec * SECOND + now.tv_usec - esp_timer_get_time();
}

void putTime(int64_t bt, int64_t offset) {
  put(",\"bt\":%lld,\"t\":", (long long)bt);
  if (offset) put("%lld", (long long)(bt + offset));
  else put("null");
}

// The envelope. `seq` counts every message built, sent or not, so a lost one leaves a gap.
void startMessage(const char *type) {
  used = 0;
  put("{\"src\":\"band\",\"band\":\"%s\",\"boot\":%lu,\"seq\":%lu,\"type\":\"%s\",\"session\":null", bandId.c_str(),
      (unsigned long)boot, (unsigned long)++seq, type);
}

// Hands the finished message to the sender task, so a slow connection never holds up the readings.
void queueMessage() {
  char *copy = strdup(msg);
  if (!copy || xQueueSend(outQueue, &copy, 0) != pdTRUE) {
    free(copy);
    dropped++;
  }
}

void putSeries(Series &s, int64_t offset, bool &first) {
  if (s.n == 0) return;
  double dt = (double)(s.lastBt - s.prevBt) / s.n;  // measured over this message's samples, never the nominal rate
  int64_t bt = s.burst ? s.prevBt + (int64_t)dt : s.firstBt;
  put("%s{\"s\":\"%s\"", first ? "" : ",", s.name);
  putTime(bt, offset);
  put(",\"dt\":%.1f,\"v\":[", dt);
  for (int i = 0; i < s.n; i++) {
    if (i) put(",");
    if (isnan(s.v[i])) put("null");
    else put(s.format, s.v[i]);
  }
  put("]}");
  first = false;
  s.prevBt = s.lastBt;
  s.n = 0;
}

void sendData() {
  int64_t offset = utcOffset();
  startMessage("data");
  if (!synced) {
    put(",\"clock\":{\"src\":\"none\"}");
  } else {
    long long age = (millis() - lastSyncMs) / 1000;
    put(",\"clock\":{\"src\":\"%s\",\"age\":%lld}", age > 900 ? "holdover" : "ntp", age);
  }
  eda.name = digitalRead(PLUG_DET) ? "EDA:LEAD" : "EDA";  // named from D8 as read back (../FIRMWARE.md, "Signals")
  put(",\"d\":[");
  bool first = true;
  for (Series *s : { &eda, &ppg, &act, &therm }) putSeries(*s, offset, first);
  put("]}");
  queueMessage();
}

void sendStatus() {
  bool usb = digitalRead(VBUS_DIV);
  const char *contact = !usb && edaCount && edaSum / edaCount >= 0.05f ? "ok" : "open";
  edaSum = 0;
  edaCount = 0;
  float percent = batteryPercent();
  int rssi = WiFi.RSSI();
  startMessage("status");
  put(",\"bat\":%.1f,\"mv\":%d,\"crate\":%.1f,\"usb\":%s,\"rssi\":%d,\"link\":\"mqtt\",\"contact\":\"%s\","
      "\"site\":\"%s\",\"backlog\":%d,\"fw\":\"%s\"}",
      percent, (int)lroundf(cellVolts() * 1000), chargeRate(), usb ? "true" : "false", rssi, contact,
      digitalRead(PLUG_DET) ? "lead" : "wrist", (int)backlog, FW);
  queueMessage();
  say("Status sent: battery %.0f%%, signal %d dBm.\n", percent, rssi);
}

void sendEvent(const char *kind, const char *more) {
  startMessage("event");
  put(",\"kind\":\"%s\"", kind);
  putTime(esp_timer_get_time(), utcOffset());
  put("%s}", more);
  queueMessage();
}

void sendLowBattery(float percent, float volts) {
  char more[96];
  snprintf(more, sizeof more, ",\"bat\":%.1f,\"mv\":%d", percent, (int)lroundf(volts * 1000));
  sendEvent("low_battery", more);
}

// ---- The hub (../FIRMWARE.md, "Connection to OpenX") ----

String urlEncode(const String &text) {
  const char *hex = "0123456789ABCDEF";
  String out;
  for (unsigned int i = 0; i < text.length(); i++) {
    unsigned char c = text[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      out += (char)c;
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 15];
    }
  }
  return out;
}

// IoT Hub's SAS token, signed with the device key and good for an hour. It is never printed or stored.
bool mintToken() {
  time_t now = time(nullptr);
  if (now < 1700000000) return false;  // the clock isn't set
  long long expiry = (long long)now + TOKEN_SECONDS;
  String sr = urlEncode(hub + "/devices/" + device);
  char toSign[256];
  int length = snprintf(toSign, sizeof toSign, "%s\n%lld", sr.c_str(), expiry);
  if (length <= 0 || length >= (int)sizeof toSign) return false;
  uint8_t secret[64], mac[32], sig[48];
  size_t secretLength = 0, sigLength = 0;
  if (mbedtls_base64_decode(secret, sizeof secret, &secretLength, (const uint8_t *)key.c_str(), key.length())) {
    return false;
  }
  mbedtls_md_hmac(mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), secret, secretLength, (const uint8_t *)toSign, length,
                  mac);
  memset(secret, 0, sizeof secret);
  mbedtls_base64_encode(sig, sizeof sig, &sigLength, mac, sizeof mac);
  snprintf(token, sizeof token, "SharedAccessSignature sr=%s&sig=%s&se=%lld", sr.c_str(),
           urlEncode(String((char *)sig)).c_str(), expiry);
  return true;
}

void onHub(void *, esp_event_base_t, int32_t id, void *data) {
  esp_mqtt_event_handle_t event = (esp_mqtt_event_handle_t)data;
  switch (id) {
    case MQTT_EVENT_BEFORE_CONNECT:  // every connection gets a fresh token, so a renewal is just a reconnect
      if (mintToken()) esp_mqtt_set_config(event->client, &mqttConfig);
      break;
    case MQTT_EVENT_CONNECTED:
      hubUp = true;
      connects++;
      break;
    case MQTT_EVENT_DISCONNECTED:
      hubUp = false;
      break;
    case MQTT_EVENT_ERROR:
      if (event->error_handle->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
        lastRefusal = event->error_handle->connect_return_code;
        refusals++;
      } else if (event->error_handle->error_type == MQTT_ERROR_TYPE_TCP_TRANSPORT) {
        lastTlsError = event->error_handle->esp_tls_last_esp_err;
        lastSocketError = event->error_handle->esp_transport_sock_errno;
        transportErrors++;
      }
      break;
    default:
      break;
  }
}

// Moves each message from the queue to the MQTT outbox. It can wait while the client connects, and the readings
// carry on meanwhile.
void senderTask(void *) {
  for (;;) {
    char *message;
    if (xQueueReceive(outQueue, &message, pdMS_TO_TICKS(1000)) == pdTRUE) {
      if (esp_mqtt_client_enqueue(mqtt, topic.c_str(), message, 0, 1, 0, true) < 0) dropped++;  // the outbox is full
      free(message);
    }
    backlog = esp_mqtt_client_get_outbox_size(mqtt);
  }
}

void startHub() {
  mqttUri = "mqtts://" + hub + ":8883";
  mqttUser = hub + "/" + device + "/?api-version=2020-09-30";
  topic = "devices/" + device + "/messages/events/$.ct=application%2Fjson&$.ce=utf-8";
  mqttConfig.broker.address.uri = mqttUri.c_str();
  mqttConfig.broker.verification.certificate = ROOTS;
  mqttConfig.credentials.client_id = device.c_str();
  mqttConfig.credentials.username = mqttUser.c_str();
  mqttConfig.credentials.authentication.password = token;
  mqttConfig.network.refresh_connection_after_ms = REFRESH_MS;
  mqttConfig.buffer.size = 4096;
  mqttConfig.outbox.limit = 64 * 1024;
  mintToken();
  mqtt = esp_mqtt_client_init(&mqttConfig);
  esp_mqtt_client_register_event(mqtt, MQTT_EVENT_ANY, onHub, nullptr);
  xTaskCreate(senderTask, "sender", 4096, nullptr, 1, nullptr);
  esp_mqtt_client_start(mqtt);
}

// ---- Wi-Fi and the clock ----

void onWifiLost(arduino_event_id_t, arduino_event_info_t info) {
  wifiReason = info.wifi_sta_disconnected.reason;
}

void onClockSync(struct timeval *) {
  lastSyncMs = millis();
  synced = true;
}

void startNetwork() {
  started = true;
  WiFi.persistent(false);  // the settings already live in this sketch's own store
  WiFi.mode(WIFI_STA);
  WiFi.onEvent(onWifiLost, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.begin(wifiName.c_str(), wifiPass.c_str());
  sntp_set_time_sync_notification_cb(onClockSync);
  sntp_set_sync_interval(10 * 60 * 1000);
  configTime(0, 0, "time.cloudflare.com", "time.windows.com");
}

const char *wifiHint(int reason) {
  switch (reason) {
    case 201: return ": no network with that name in range. It must be a 2.4 GHz network.";
    case 2:
    case 15:
    case 202:
    case 204: return ": check the password.";
    default: return ".";
  }
}

void runNetwork() {
  static bool wifiWasUp = false, clockSeen = false, hubWasUp = false;
  static uint32_t wifiLostAt = 0, helloFor = 0, refusalsSeen = 0, transportSeen = 0;

  bool wifiUp = WiFi.isConnected();
  if (wifiUp != wifiWasUp) {
    wifiWasUp = wifiUp;
    if (wifiUp) {
      say("Wi-Fi joined, signal %d dBm.\n", (int)WiFi.RSSI());
    } else {
      wifiLostAt = millis();
      say("Wi-Fi lost (reason %d)%s\n", (int)wifiReason, wifiHint(wifiReason));
    }
  }
  if (!wifiUp && millis() - wifiLostAt > 60000) {  // Arduino keeps retrying too; this starts over now and then
    wifiLostAt = millis();
    WiFi.disconnect();
    WiFi.begin(wifiName.c_str(), wifiPass.c_str());
  }
  if (!clockSeen && synced) {
    clockSeen = true;
    say("Clock set.\n");
  }
  if (clockSeen && !mqtt) {
    say("Connecting to the hub.\n");
    startHub();
  }
  if (connects != helloFor) {
    helloFor = connects;
    say("Hub connected.\n");
    char more[40];
    snprintf(more, sizeof more, ",\"fw\":\"%s\"", FW);
    sendEvent("hello", more);
    sendStatus();
  }
  if (hubWasUp && !hubUp) say("The hub connection dropped. It reconnects by itself.\n");
  hubWasUp = hubUp;
  if (refusals != refusalsSeen) {
    refusalsSeen = refusals;
    say("The hub refused the connection (code %d)%s\n", (int)lastRefusal,
        lastRefusal == 5 ? ": send conn again, with this band's own Device ConnStr." : ".");
  }
  if (transportErrors != transportSeen) {
    transportSeen = transportErrors;
    say("Can't reach the hub yet (TLS 0x%x, socket %d). It tries again every 10 s.\n", (unsigned)lastTlsError,
        (int)lastSocketError);
  }
}

// ---- Settings ----

String line, pendingWifi;
bool wantPassword = false;

void loadSettings() {
  bandId = store.getString("band", "");
  String wifi = store.getString("wifi", "");
  int cut = wifi.indexOf('\n');
  wifiName = cut < 0 ? wifi : wifi.substring(0, cut);
  wifiPass = cut < 0 ? String("") : wifi.substring(cut + 1);
  hub = store.getString("hub", "");
  device = store.getString("device", "");
  key = store.getString("key", "");
}

bool settingsComplete() {
  return bandId.length() && wifiName.length() && hub.length() && device.length() && key.length();
}

void settingsChanged() {
  if (started) {
    Serial.println("Saved. Send restart to use it.");
    return;
  }
  loadSettings();
  if (settingsComplete()) Serial.println("All set. Connecting.");
}

void setBand(const String &id) {
  bool ok = id.length() > 0 && id.length() <= 8;
  for (unsigned int i = 0; ok && i < id.length(); i++) ok = isalnum((unsigned char)id[i]) || id[i] == '-';
  if (!ok) {
    Serial.println("Send band and the band ID printed on it, like: band B01");
    return;
  }
  store.putString("band", id);
  Serial.printf("Band ID saved: %s\n", id.c_str());
  settingsChanged();
}

void setWifi(const String &name) {
  if (name.length() == 0 || name.length() > 32) {
    Serial.println("Send wifi and the network's name, like: wifi MyNetwork");
    return;
  }
  pendingWifi = name;
  wantPassword = true;
  Serial.println("Now send the network's password. It won't be shown.");
}

// Takes OpenX's Device ConnStr: HostName=...;DeviceId=...;SharedAccessKey=... Nothing from it is printed except the
// device ID's last 4 characters.
void setConnection(const String &text) {
  String host, id, secret;
  int from = 0;
  while (from < (int)text.length()) {
    int end = text.indexOf(';', from);
    if (end < 0) end = text.length();
    String part = text.substring(from, end);
    int equals = part.indexOf('=');
    if (equals > 0) {
      String name = part.substring(0, equals), value = part.substring(equals + 1);
      name.trim();
      value.trim();
      if (name == "HostName") host = value;
      else if (name == "DeviceId") id = value;
      else if (name == "SharedAccessKey") secret = value;
    }
    from = end + 1;
  }
  uint8_t decoded[64];
  size_t decodedLength = 0;
  bool keyOk = secret.length() &&
               !mbedtls_base64_decode(decoded, sizeof decoded, &decodedLength, (const uint8_t *)secret.c_str(),
                                      secret.length()) &&
               decodedLength >= 16;
  memset(decoded, 0, sizeof decoded);
  if (!host.length() || !id.length() || !keyOk) {
    Serial.println("That isn't a device connection string. Copy the Device ConnStr (primary) from the band's Data "
                   "Connection, then send conn followed by all of it.");
    return;
  }
  store.putString("hub", host);
  store.putString("device", id);
  store.putString("key", secret);
  Serial.printf("Connection saved, for the device ending %s. The key is kept and never shown.\n", lastFour(id).c_str());
  settingsChanged();
}

void show() {
  String wifi = store.getString("wifi", ""), id = store.getString("device", "");
  Serial.printf("band %s, Wi-Fi %s, hub %s, device %s, key %s, boot %lu, %s\n",
                store.getString("band", "").length() ? store.getString("band", "").c_str() : "not set",
                wifi.length() ? "set" : "not set", store.getString("hub", "").length() ? "set" : "not set",
                id.length() ? ("ending " + lastFour(id)).c_str() : "not set",
                store.getString("key", "").length() ? "set" : "not set", (unsigned long)boot, FW);
}

void handleLine() {
  if (wantPassword) {  // the line after `wifi <name>`, kept as typed and never printed
    wantPassword = false;
    store.putString("wifi", pendingWifi + "\n" + line);
    Serial.println("Wi-Fi saved.");
    settingsChanged();
    return;
  }
  String text = line;
  text.trim();
  int space = text.indexOf(' ');
  String command = space < 0 ? text : text.substring(0, space);
  String rest = space < 0 ? String("") : text.substring(space + 1);
  rest.trim();
  command.toLowerCase();
  if (command == "band") setBand(rest);
  else if (command == "wifi") setWifi(rest);
  else if (command == "conn") setConnection(rest);
  else if (command == "show") show();
  else if (command == "restart") {
    Serial.println("Restarting.");
    Serial.flush();
    delay(200);
    ESP.restart();
  } else {
    Serial.println("Not a command. Send band, wifi, conn, show or restart.");  // never echoed: it could be a key
  }
}

void serviceSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r' || c == '\n') {
      if (line.length()) handleLine();
      line = "";
    } else if (line.length() < 400) {
      line += c;
    }
  }
}

// ---- Power ----

// After the last low_battery message: everything off, then deep sleep with no wake-up (../FIRMWARE.md, "Power").
void sleepForGood() {
  for (uint32_t start = millis(); mqtt && (uxQueueMessagesWaiting(outQueue) || backlog > 0) && millis() - start < 10000;) {
    delay(100);
  }
  if (mqtt) esp_mqtt_client_stop(mqtt);
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
  stopSensing();
  write16(TMP, 0x01, 0x0620);      // the temperature sensor's shutdown mode, with its other defaults
  digitalWrite(STATUS_LED, HIGH);  // off
  gpio_hold_en((gpio_num_t)VLED_EN);
  gpio_hold_en((gpio_num_t)STATUS_LED);
  esp_deep_sleep_start();
}

void checkBattery(int64_t now) {
  static int64_t next = 0;
  static int emptyReadings = 0;
  if (onUsb || now < next) return;
  next = now + 10 * SECOND;
  float percent = batteryPercent(), volts = cellVolts();
  if (!lowBattery && percent <= LOW_PERCENT) {
    lowBattery = true;
    if (mqtt) sendLowBattery(percent, volts);
  }
  // Two readings 10 s apart, so one dip under a radio burst doesn't end the run.
  emptyReadings = percent <= EMPTY_PERCENT || volts <= EMPTY_VOLTS ? emptyReadings + 1 : 0;
  if (emptyReadings >= 2) {
    if (mqtt) sendLowBattery(percent, volts);
    sleepForGood();
  }
}

// ---- Arduino ----

void setup() {
  gpio_hold_dis((gpio_num_t)VLED_EN);  // in case the last run ended in deep sleep
  gpio_hold_dis((gpio_num_t)STATUS_LED);
  pinMode(VLED_EN, OUTPUT);
  digitalWrite(VLED_EN, LOW);
  pinMode(STATUS_LED, OUTPUT);
  digitalWrite(STATUS_LED, LOW);  // lit while starting
  pinMode(PLUG_DET, OUTPUT_OPEN_DRAIN);
  digitalWrite(PLUG_DET, HIGH);  // released: the finger lead
  for (uint8_t pin : { PPG_INT, IMU_INT, VBUS_DIV, ADC_RDY, GAUGE_ALRT }) pinMode(pin, INPUT);
  Serial.begin(115200);
  Wire.begin();
  Wire.setClock(400000);
  write16(GAUGE, 0x0A, 0x0000);  // no hibernation, so the gauge's readings stay fresh
  store.begin("gamenight");
  boot = store.getULong("boot", 0) + 1;
  store.putULong("boot", boot);
  loadSettings();
  outQueue = xQueueCreate(16, sizeof(char *));
  delay(2000);
  onUsb = digitalRead(VBUS_DIV);
  if (!onUsb && cellVolts() <= EMPTY_VOLTS) sleepForGood();  // too low to start
  if (!onUsb) startSensing();
}

void loop() {
  static int64_t nextData = 0, nextStatus = 0, nextPrompt = 0;
  int64_t now = esp_timer_get_time();

  bool usb = digitalRead(VBUS_DIV);
  if (usb != onUsb) {
    onUsb = usb;
    if (usb) {
      stopSensing();
      lowBattery = false;
    } else {
      startSensing();
    }
    if (mqtt) sendEvent(usb ? "usb_on" : "usb_off", "");
  }
  if (onUsb) serviceSerial();

  if (!started && settingsComplete()) startNetwork();
  if (started) runNetwork();

  if (sensing) {
    measureEda();
    if (now - lastThermBt >= SECOND) readTemperature(now);
  } else {
    for (int i = 0; i < 10; i++) {
      updateLed();
      delay(10);
    }
  }

  now = esp_timer_get_time();
  if (now >= nextData) {
    nextData += SECOND;
    if (nextData <= now) nextData = now + SECOND;  // fallen behind: start the count again
    if (sensing && mqtt) sendData();
    else
      for (Series *s : { &eda, &ppg, &act, &therm }) s->restart(now);
  }
  if (mqtt && now >= nextStatus) {
    nextStatus = now + 15 * SECOND;
    sendStatus();
  }
  checkBattery(now);
  if (onUsb && !started && now >= nextPrompt) {
    nextPrompt = now + 10 * SECOND;
    Serial.println("Not set up yet. Send band, wifi and conn (see the top of the sketch, or BRINGUP.md section 6).");
  }
}
