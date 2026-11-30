/* ============================================================
   velvet rot — "now spinning" selector  (ESP32)
   ------------------------------------------------------------
   Turn the knob to pick a record, press the button to flag it
   as "now spinning" on the site. Talks to the FastAPI backend
   over Wi-Fi.

   Hardware:
     - ESP32 dev board
     - Potentiometer  -> wiper to GPIO34 (ADC), ends to 3V3 & GND
     - Push button    -> one leg to GPIO27, other leg to GND
     - SSD1306 OLED (I2C, optional) -> VCC 3V3, GND, SDA 21, SCL 22

   Arduino IDE libraries (Library Manager):
     - ArduinoJson   (v7, by Benoit Blanchon)
     - Adafruit SSD1306  + Adafruit GFX   (only if USE_OLED = 1)
   Board: "ESP32 Dev Module" (install the esp32 board package first).
   ============================================================ */

#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>

// ---------- CONFIG — edit these ----------
const char* WIFI_SSID = "YOUR_WIFI";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// Your site. For local testing use the VM/PC IP over HTTP:
//   SITE_HOST="192.168.1.50"; SITE_PORT=8139; USE_HTTPS=false
// For the deployed site over HTTPS:
//   SITE_HOST="velvetrot.ru"; SITE_PORT=443; USE_HTTPS=true
const char* SITE_HOST = "192.168.0.10";
const int   SITE_PORT = 8139;
const bool  USE_HTTPS = false;

const char* ADMIN_PASSWORD = "YOUR_ADMIN_PASSWORD";   // same as backend .env
// -----------------------------------------

#define USE_OLED 1          // set to 0 if you don't have an OLED yet

#define POT_PIN  34         // potentiometer wiper (ADC, input-only pin)
#define BTN_PIN  27         // button to GND, uses internal pull-up

#if USE_OLED
  #include <Wire.h>
  #include <Adafruit_GFX.h>
  #include <Adafruit_SSD1306.h>
  Adafruit_SSD1306 oled(128, 64, &Wire, -1);
#endif

const int   MAX_ALBUMS = 120;
String  albIds[MAX_ALBUMS];
String  albTitles[MAX_ALBUMS];
String  albArtists[MAX_ALBUMS];
bool    albSpin[MAX_ALBUMS];
int     albumCount = 0;

String  token = "";
int     selected = 0;
float   potEMA = 0;          // smoothed ADC reading
int     stableIdx = 0, stableCount = 0;
unsigned long lastBtnMs = 0;
int     lastBtnState = HIGH;
unsigned long lastRefresh = 0;
String  flash = "";          // transient status line
unsigned long flashUntil = 0;

// ---------- small helpers ----------
String baseUrl() {
  String u = USE_HTTPS ? "https://" : "http://";
  u += SITE_HOST;
  if (!(USE_HTTPS && SITE_PORT == 443) && !(!USE_HTTPS && SITE_PORT == 80)) {
    u += ":" + String(SITE_PORT);
  }
  return u;
}

// Perform an HTTP request. Returns status code, fills `out` with the body.
int httpReq(const char* method, const String& path, const String& body,
            bool auth, String& out) {
  WiFiClient plain;
  WiFiClientSecure secure;
  if (USE_HTTPS) secure.setInsecure();        // skip cert check (home use)
  HTTPClient http;
  String url = baseUrl() + path;
  bool ok = USE_HTTPS ? http.begin(secure, url) : http.begin(plain, url);
  if (!ok) { out = ""; return -1; }
  if (body.length()) http.addHeader("Content-Type", "application/json");
  if (auth && token.length()) http.addHeader("Authorization", "Bearer " + token);

  int code;
  if (strcmp(method, "POST") == 0)      code = http.POST(body);
  else if (strcmp(method, "PUT") == 0)  code = http.PUT(body);
  else                                   code = http.GET();
  out = http.getString();
  http.end();
  return code;
}

bool login() {
  String body = String("{\"password\":\"") + ADMIN_PASSWORD + "\"}";
  String resp;
  int code = httpReq("POST", "/api/login", body, false, resp);
  if (code == 200) {
    JsonDocument d;
    if (!deserializeJson(d, resp)) { token = d["token"].as<String>(); return true; }
  }
  Serial.printf("login failed: %d\n", code);
  return false;
}

bool fetchAlbums() {
  String resp;
  int code = httpReq("GET", "/api/albums/brief", "", false, resp);
  if (code != 200) { Serial.printf("fetch failed: %d\n", code); return false; }
  JsonDocument doc;
  if (deserializeJson(doc, resp)) return false;
  albumCount = 0;
  for (JsonObject o : doc.as<JsonArray>()) {
    if (albumCount >= MAX_ALBUMS) break;
    albIds[albumCount]     = o["id"].as<String>();
    albTitles[albumCount]  = o["title"].as<String>();
    albArtists[albumCount] = o["artist"].as<String>();
    albSpin[albumCount]    = o["nowSpinning"].as<bool>();
    albumCount++;
  }
  if (selected >= albumCount) selected = max(0, albumCount - 1);
  Serial.printf("loaded %d albums\n", albumCount);
  return true;
}

void toggleSpin(int idx) {
  if (idx < 0 || idx >= albumCount) return;
  String resp;
  String path = "/api/albums/" + albIds[idx] + "/now-spinning";
  int code = httpReq("POST", path, "", true, resp);
  if (code == 401) {                 // token expired -> re-login and retry once
    if (login()) code = httpReq("POST", path, "", true, resp);
  }
  if (code == 200) {
    JsonDocument d; deserializeJson(d, resp);
    bool on = d["nowSpinning"].as<bool>();
    for (int i = 0; i < albumCount; i++) albSpin[i] = false;
    albSpin[idx] = on;
    flash = on ? "* now spinning" : "cleared";
  } else {
    flash = "error " + String(code);
  }
  flashUntil = millis() + 1400;
}

// ---------- display ----------
void draw() {
#if USE_OLED
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.print("VELVET ROT");
  oled.setCursor(92, 0);
  if (albumCount) oled.printf("%d/%d", selected + 1, albumCount);
  oled.drawFastHLine(0, 10, 128, SSD1306_WHITE);

  if (albumCount == 0) {
    oled.setCursor(0, 26); oled.print("no records yet");
  } else {
    oled.setCursor(0, 16); oled.print(albArtists[selected].substring(0, 21));
    oled.setTextSize(1);
    oled.setCursor(0, 28);
    String t = albTitles[selected];
    oled.print(t.substring(0, 21));
    if (t.length() > 21) { oled.setCursor(0, 38); oled.print(t.substring(21, 42)); }
  }

  oled.drawFastHLine(0, 54, 128, SSD1306_WHITE);
  oled.setCursor(0, 56);
  if (millis() < flashUntil)                 oled.print(flash);
  else if (albumCount && albSpin[selected])  oled.print("* NOW SPINNING");
  else                                       oled.print("press = spin");
  oled.display();
#else
  // no screen: report over Serial
  static int lastShown = -1;
  if (selected != lastShown && albumCount) {
    Serial.printf("[%d/%d] %s - %s%s\n", selected + 1, albumCount,
                  albArtists[selected].c_str(), albTitles[selected].c_str(),
                  albSpin[selected] ? "  (now spinning)" : "");
    lastShown = selected;
  }
#endif
}

void connectWiFi() {
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("wifi");
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 20000) {
    delay(300); Serial.print(".");
  }
  Serial.println(WiFi.status() == WL_CONNECTED ? " ok" : " FAILED");
}

void setup() {
  Serial.begin(115200);
  pinMode(BTN_PIN, INPUT_PULLUP);
  analogReadResolution(12);            // 0..4095
#if USE_OLED
  Wire.begin(21, 22);
  oled.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  oled.clearDisplay(); oled.setTextColor(SSD1306_WHITE);
  oled.setCursor(0, 28); oled.print("velvet rot..."); oled.display();
#endif
  connectWiFi();
  login();
  fetchAlbums();
  lastRefresh = millis();
}

void loop() {
  if (WiFi.status() != WL_CONNECTED) { connectWiFi(); }

  // smooth the knob and map to an index with a little hysteresis
  potEMA = 0.8 * potEMA + 0.2 * analogRead(POT_PIN);
  if (albumCount > 0) {
    int idx = (int)(potEMA * albumCount / 4096.0);
    if (idx >= albumCount) idx = albumCount - 1;
    if (idx == stableIdx) { if (stableCount < 6) stableCount++; }
    else { stableIdx = idx; stableCount = 0; }
    if (stableCount >= 4 && selected != stableIdx) selected = stableIdx;
  }

  // debounced button -> toggle now spinning
  int b = digitalRead(BTN_PIN);
  if (lastBtnState == HIGH && b == LOW && millis() - lastBtnMs > 200) {
    lastBtnMs = millis();
    toggleSpin(selected);
  }
  lastBtnState = b;

  // refresh the list every 30s so the device reflects web edits
  if (millis() - lastRefresh > 30000) { fetchAlbums(); lastRefresh = millis(); }

  draw();
  delay(30);
}
