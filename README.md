# Market watch: live CFD outlooks

A free, self-updating web page for Henry Hub natural gas (the NATGAS CFD's underlying): live front-month price, 1 / 3 / 5-day forecast ranges, the signals behind them, and the latest headlines from trusted outlets.

- **Hosting:** GitHub Pages (free).
- **Server refresh:** GitHub Actions about every 5 minutes — NATGAS and Brent prices every run, stock quotes every 10–15 minutes (free Twelve Data plan), news every run.
- **News watcher:** a separate job checks the news every minute and sends market-moving headlines to Telegram at once (see "News every minute" below).
- **Page refresh:** the open page checks for new data every minute.
- **Forecast:** a transparent rules-based model (volatility ranges + news sentiment + trend, momentum and RSI). See "How the forecast works" on the page.

## Set up (about 5 minutes)

1. Create a **public** repository on GitHub (e.g. `natgas-live`). It must be public: scheduled Actions are free and unlimited only on public repos.
2. Upload everything in this folder to it (keep the folder structure, including `.github/workflows/update.yml`).
   - Web: on the repo page choose **Add file → Upload files**, drag the folder contents in, commit.
   - Or command line: `git init && git add . && git commit -m "NATGAS live" && git branch -M main && git remote add origin https://github.com/echirileac/Trading.git && git push -u origin main`
3. In the repo go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. Go to **Actions**, open **Update NATGAS forecast**, click **Run workflow**. After ~1 minute the page is live at `https://echirileac.github.io/Trading/`.

From then on it refreshes itself about every 5 minutes.

## Watchlist: any market (added November 2026)

- NATGAS is built in. Add up to 8 more markets (stocks, ETFs, indices, forex, crypto, metals, oil) from the page: **+ Add market** → search → **Add**. That opens a pre-filled GitHub issue; press **Create** and the `Watchlist change` workflow updates `watchlist.json`, rebuilds the site and closes the issue (about 2 minutes). Only the repository owner's requests are applied.
- Remove a market with the **Remove** button next to its name (same GitHub flow), or edit `watchlist.json` directly.
- Prices for these markets come from **Twelve Data**. Add your free API key once: GitHub repo → Settings → Secrets and variables → Actions → **New repository secret**, name `TWELVE_DATA_KEY`.
- Free plan limits (800 requests/day, 8/minute) mean live quotes refresh every 10–15 minutes depending on how many markets you watch; daily history is fetched once a day.
- The free plan covers US listings, forex and crypto. Listings on other exchanges (for example a US stock's Swiss or German line) and some indices need a paid plan: the search marks them "Paid data plan" and the watchlist job refuses them. Pick the NASDAQ or NYSE listing instead.

## Pro chart and AI analyst (added November 2026)

- **Live chart (default view):** TradingView's free Advanced Chart widget, loaded from tradingview.com with its own data, so it needs no key and has no request limit. Real candles on every timeframe, volume, 100+ indicators, drawing tools. Forex and crypto are real-time, stocks are delayed. Commodities and indices use CFD symbols (NATGAS: `OANDA:NATGASUSD`, Brent: `TVC:UKOIL`) because exchange futures are not in the free widget. The symbol is worked out from each market; set `"tv": "EXCHANGE:SYMBOL"` on a market in `watchlist.json` to fix it for everyone, or type one under the chart to change it in your own browser.
- **Forecast view:** daily candlesticks (TradingView Lightweight Charts, bundled in `site/vendor`), 1M/3M/6M/1Y, zoom and pan, toggles for 20/50/200-day averages, Bollinger bands, the model's forecast lines, and RSI / MACD panels. Your choices are remembered per browser.
- **AI analyst:** each market's indicators, key levels, quant forecast and latest trusted news (with what was read in full) go to an AI model, which writes a short note: stance, summary, chart and news bullets, levels to watch, 1/3/5-day outlook, what would change the view, risks. The note says which model wrote it.
  - **Free:** a Groq key (console.groq.com → API keys, no card needed) saved as repository secret `GROQ_API_KEY`. Uses `openai/gpt-oss-120b`, then `openai/gpt-oss-20b` (free plan: about 1,000 requests and 200K tokens a day per model, 8K tokens a minute). GitHub Models is not used: GitHub retired it on 2026-07-30.
  - **Paid upgrade (optional):** repository secret `ANTHROPIC_API_KEY` puts Claude (`AI_MODEL`, default `claude-sonnet-5-5`) first in line; about 1 cent per note.
  - Cadence: about every hour per market while it trades (6 hours when closed), sooner after a 1.5% move, at most 1 note per refresh. Change with repository variables `AI_EVERY_MIN`, `AI_PROVIDERS` (order, default `anthropic,groq`; a provider without a key is skipped), `GROQ_MODELS`.
  - A model that hits its limit is skipped until the next refresh; if every option is exhausted the page keeps showing the previous note.
- **AI news scoring for stocks:** the keyword lists are tuned for commodities, so for stocks and ETFs each new headline is read once by a free Groq model (`openai/gpt-oss-20b`, then `openai/gpt-oss-120b`; the analyst note starts on 120b and each model has its own free daily allowance; Groq's Llama models left the free plan on 16 Aug 2026). It marks stories that are not really about the company (left out of the forecast) and rates the rest from -2 to +2 for the next 1-5 sessions, with a short reason shown under each story. That rating is 75% of the story's score, the keyword score of the article text 25%. Scores are cached per headline, so only new headlines are sent, one batch per stock per news refresh (at most 6 requests per build). Since December 2026 Google's free Gemini Flash-Lite goes first when `GEMINI_API_KEY` is set (see "News every minute"), Groq is the backup; without it, or if Groq fails, keyword scoring is used and it retries at the next news refresh. Repository variables: `NEWS_AI_MODELS`, `NEWS_AI_CATEGORIES` (default `equity,etf,energy` since 8 Dec 2026, so natural gas headlines are AI-scored too; add e.g. `metal` to extend it).

## News every minute (added December 2026)

- **What it does:** `.github/workflows/newswatch.yml` checks each market's news searches every minute (main search every minute, the others every 3 minutes), has new headlines judged by AI, and sends market-moving ones to Telegram straight away, in the same "Important news" format. The site itself still rebuilds every 5 minutes: a 1-minute deploy cadence froze GitHub Pages on 12 Nov 2026, so the watcher never deploys.
- **AI:** a free **Google AI Studio** key (aistudio.google.com → Get API key, no card) saved as repository secret `GEMINI_API_KEY`. Headlines go to `gemini-3.5-flash-lite`, then `gemini-3.1-flash-lite` (repository variable `GEMINI_MODELS`), with Groq's free models as a backup (at most one Groq request per 5 minutes from the watcher, so Groq's allowance stays with the analyst notes). Added because the free Groq allowance was running out for hours a day.
- **One judgment per headline:** the watcher saves its memory (headlines seen, AI judgments, alerts sent) to the Actions cache every 5 minutes. The 5-minute build restores the newest copy, reuses those judgments, and lists the watcher's alerts under Recent alerts without sending them again.
- **Safety nets:** without `GEMINI_API_KEY`, or when the watcher has not run for 15 minutes, the 5-minute build sends the news alerts itself, as before. The per-market Telegram switch, `ALERT_MARKETS`, `ALERT_TYPES` and quiet hours apply. Each watcher run lasts about 55 minutes and starts the next; the 5-minute build restarts it if the chain stops. Repository variable `NEWSWATCH=off` stops it.
- **Limits:** Google News itself often lists a story several minutes after it is published, so "every minute" means we see it within a minute of Google listing it.

## Timeframes: 15 minutes, 1 hour, 1 day (added November 2026)

On every build each market's 15-minute, 1-hour and daily charts are read with the same fixed textbook rules (`scripts/mtf.mjs`), and the page shows them side by side in a **Timeframes** card with one verdict.

- **Per timeframe**, a score from -1 to +1: half trend (price against its 20- and 50-bar averages, rising or falling highs and lows, ADX for strength), 30% momentum (RSI, MACD), 20% chart patterns.
- **Patterns:** engulfing bars, hammer / shooting star, morning / evening star, double top / bottom, head and shoulders, breakout from the last 20 bars, RSI divergence, a pullback that ends inside a trend, MACD and average crossovers, golden / death cross on the daily chart. A pattern counts only once its bar has closed.
- **Verdict:** Alexander Elder's triple-screen reading: the daily chart sets the direction, the 1-hour chart shows the pullback, the 15-minute chart times the turn ("All three point up", "Pullback buy setup", "Pullback inside a daily uptrend", and so on). The overview table shows one arrow per timeframe.
- **Scored, not assumed:** every pattern is checked against what the market did next (the close 1 hour later for 15-minute bars, 4 hours for 1-hour bars, 3 sessions for daily bars), on the history available and again from the day this went live (kept in `data/h/<id>.json`). The card prints the hit rate next to each pattern; near 50% means it has been no better than a coin flip on that market.
- **Part of the forecast (since 13 Nov 2026).** The combined reading takes 15% of the forecast's lean; the other signals share the remaining 85% in their usual proportions (news 38%, trend 17%, RSI 17%, momentum 13%). Until at least one timeframe has enough bars, the other signals keep their full weights. The forecast card shows the verdict and the three arrows, and the reading is logged with every published forecast, so it gets a track record like the other signals. Keep in mind: on a year of daily bars for natural gas and Brent its daily part pointed the right way 47-56% of the time, which is no measurable edge; judge the weight from the published record (late December). The repository variable `MTF_WEIGHT` changes the share (`0` = shown but not counted, at most `0.5`).
- **Data:** natural gas and Brent use 15-minute bars built from the site's own price samples (about one a minute, kept for 7 days), so very short spikes can be missed and the intraday history is one week. Twelve Data markets use the exchange's 15-minute candles: about one request per market every 15 minutes while it trades, plus one long request a day (5,000 bars, roughly 190 US sessions) on which the patterns are scored. Quotes keep priority; candle requests use only what the free plan's 800 requests a day leave over, and slow down by themselves when more markets are watched.
- The AI analyst receives the three readings and the patterns found, and is asked to say where the timeframes agree or conflict.

## Weather outlook for natural gas (added December 2026)

- **Why:** US gas prices move most when the weather forecast changes. Before this, the forecast only saw the weather through headline words.
- **How:** about once an hour the build reads two free weather ensembles through Open-Meteo (no key): ECMWF ENS (51 runs, 15 days) and NOAA's GEFS (31 runs, 16 days), for 14 US cities weighted by winter gas use (Chicago, New York, Detroit, ...). Each run is turned into heating degree days (how far each day's mean is below 65 F) and the runs are averaged; the two ensembles are blended 60/40 (ECMWF is the more skilful) on the days both cover. Ensemble averages are steadier and more accurate past the first week than a single run, which flips from one update to the next. The outlook is compared with the one read about a day earlier: colder than a day ago leans up, warmer leans down, the same reads 0 (a cold spell that was already forecast is already in the price). A change of 12 heating degree days gives a reading of about 0.76. It is also compared with normal: 30-year (1991-2020) daily normals for the same basket, from the ERA5 reanalysis (`scripts/weather-normals.mjs`), and the share of ensemble runs that end colder than normal. Code: `scripts/weather.mjs` (tests: `node --test scripts/weather.test.mjs`).
- **Weight:** 20% of the lean for natural gas only; the other signals are scaled down to make room. It counts once a forecast from about a day ago exists (about 16 hours after the first build); until then it is shown as "not counted". The repository variable `WEATHER_WEIGHT` changes the share (`0` = shown but not counted, at most `0.5`). Old weather forecasts are not stored anywhere free, so there is no backtest: judge it from the published record.

## Alerts and Telegram (added November 2026)

Every build compares the new data with the previous build and records alerts in a **Recent alerts** card on each market page (last 7 days). Each alert fires once:

- **Price steps (▲ / ▼):** every time a market has moved 0.5% from the price at its previous price alert, in either direction. A jump of several steps between two builds is one alert with the whole move. Prices are sampled about every 5 minutes, so a spike that reverses in between is not seen. Repository variables `ALERT_STEP_PCT` (default `0.5`, `0` = off) and `ALERT_STEP_MARKETS` (default all). The page keeps the last 10 of these besides the other alerts.
- **Unusual move:** today's change is beyond the range that holds on about 90% of days for that market (and a second, "very large" level at 3 standard deviations). One per day and direction.
- **Key level break:** the price moves clearly through the 50- or 200-day average, or above the previous 20-session high / below the 20-session low. A level that moves past a still price does not count; the same level waits 6 hours before alerting again.
- **Model lean flip:** the forecast lean changes between bullish and bearish (passing through Neutral is not a flip; at most one flip alert per 2 hours).
- **AI analyst switch** between bullish and bearish in a new note (passing through neutral is not a switch; at most one per 4 hours).
- **Important news (📰):** a headline from a trusted outlet, published in the last 4 hours, that the free Groq AI judges market-moving (a supply shock, an official report far from expectations, earnings or guidance far off, a takeover, a major ruling, a sharp weather-outlook change, and similar). Routine wraps, price-move reports, previews and opinion pieces do not count. The message says whether the AI reads it as positive or negative for the price and links the article. At most 2 per market per refresh, and a story another outlet already covered in the last 12 hours is not sent again. For NATGAS and Brent the AI only screens headlines for these alerts; their forecast's news signal stays on keywords. Needs `GROQ_API_KEY`; variable `ALERT_NEWS_MAX_AGE_H` (default 4).
- **Weather outlook (🌡, natural gas):** the US 2-week heating demand outlook (the ECMWF + GFS ensembles above) gained or lost at least 10 heating degree days since the forecast of the previous weather alert (or, without one in the last 36 hours, since about a day ago), and both ensembles moved the same way, each at least half as far. A move of 20 or more fires even when they disagree, and the message says so. The message gives the change, how much of it falls in the next 7 days and after, each ensemble's change, the 3-day stretch that changed most, the outlook against normal and the chance of colder than normal, and whether it is usually bullish (colder) or bearish (warmer). At most one per 3 hours. A second kind fires when the whole outlook turns more than 8% colder or warmer than normal (it goes back to "near normal" only inside 4%, so it does not chatter). Variable `ALERT_WX_HDD` (default `10`, `0` = off).
- **Scheduled reports:** EIA storage and oil reports, Fed decisions, US inflation (CPI) and jobs reports an hour before; earnings dates from the evening before. A report shared by several markets is one message.

The first build after this was added only records the current state, so nothing old is sent.

**Get them on Telegram (free):**
1. In Telegram, message **@BotFather**, send `/newbot`, pick a name and a username ending in `bot`, and copy the token it gives you (or reuse the token of your existing alert bot).
2. Open your new bot and press **Start**.
3. In the repository: **Settings → Secrets and variables → Actions → New repository secret**: name `TELEGRAM_BOT_TOKEN`, value = the token.
4. **Actions → Telegram test → Run workflow.** The bot replies in Telegram with your chat ID (it is not written to the public log).
5. Add a second secret: `TELEGRAM_CHAT_ID` = that number.
6. Run **Telegram test** again: you get a "connected" message. If not, the run's log says what to fix (wrong token, chat not found, no Start pressed).

Alerts then arrive within about a minute or two of happening, with a link to the market. Optional repository **variables**: `ALERT_TYPES` (default `move,step,level,flip,analyst,event,news`), `ALERT_MARKETS` (e.g. `NATGAS,BRENT`; default all), `ALERT_QUIET_HOURS` (e.g. `23-7`: sent without sound during those hours, Bucharest time), `ALERT_EVENT_LEAD_MIN` (default 60), `ALERT_TZ` (default `Europe/Bucharest`). The site only sends messages, so the same bot can also run the separate alert bot.

**Switch Telegram off for one market:** every market page has a **Telegram on / off** switch at the top. It works like Add and Remove: it opens a pre-filled request on GitHub, you press **Create**, and an automatic job adds or removes the market in `telegramOff` in `watchlist.json`. From the next refresh (about 2 minutes) that market's alerts still show on the site but are not sent to Telegram; a 🔕 marks it in the watchlist. Only the repository owner's requests are applied.

## Password (added November 2026)

The page can be locked with a password. Add the repo secret `SITE_PASSWORD` (Settings -> Secrets and variables -> Actions -> New repository secret). From the next refresh every data file is published encrypted (AES-256-GCM, key from the password via PBKDF2-SHA256, 600,000 rounds), and the page asks for the password before it shows anything. "Remember on this device" keeps the key (not the password) in the browser; the **Lock** button forgets it.

- **Change the password:** put the current one in a new secret `SITE_PASSWORD_OLD`, then set `SITE_PASSWORD` to the new one. After one refresh you can delete `SITE_PASSWORD_OLD`.
- **Turn it off:** same, but delete `SITE_PASSWORD` instead of changing it.
- If a refresh cannot open the live data (wrong or missing password), it is not published: the site keeps its last data and the Actions log says "Password lock".
- Use a long passphrase (four or more unrelated words): the encrypted files are public, so a short password could be guessed offline.
- What stays public because the repo is public: the code, `watchlist.json` (which markets you follow), the Telegram on/off requests (GitHub issues) and the Actions log (which markets built; prices and the model lean are left out of it while the lock is on). The live TradingView chart shows public market data only.

## Edison Growth interface (added November 2026; the only interface since 17 November 2026)

The site's page (`site/index.html`): four places (Markets, Market, Alerts, Track record), the forecast range first and the model's lean as a small line, a Plan a trade panel (the risk helper) that draws entry, stop and target on the chart, one alert feed for every market, and a phone layout with a bottom bar. Dark and Silver (light) themes.

- **Code.** `site/app.js` fills the page (prices, forecast, charts, news, alerts, risk helper) and `site/edison.js` adds the views, tabs and extras on top.
- **Old addresses.** `edison.html` redirects to the home page, so old bookmarks and home-screen icons keep working.
- **Classic is archived** in `archive/classic/` (not published) and on the branch `archive/classic-final`; see `archive/classic/README.md`.
- When changing page code, raise the `?v=` number of `app.js` / `edison.js` in `site/index.html` so browsers load the new file.

## iPhone app (added November 2026)

The site installs as an app from Safari: open it on the iPhone, tap **Share**, then **Add to Home Screen**. It gets the Edison icon, opens full screen without Safari's bars, and opens even without a connection, showing the last data it loaded (the freshness dot says how old). Free, no App Store, no Mac. Android Chrome and desktop Chrome/Edge offer "Install app" the same way.

- **First open:** the app keeps its own storage, separate from Safari, so it asks for the password once (leave "Remember on this device" ticked).
- **Refresh:** data refreshes by itself every minute and whenever the app comes back to the front; tapping the Edison logo reloads.
- **Updates:** nothing to reinstall. Every change merged here reaches the app the next time it opens online.
- **Alerts** still arrive on Telegram.
- **Files:** `site/manifest.webmanifest` (name, icon, colours), `site/sw.js` (offline copy: always tries the network first and uses the saved copy only when it fails; other sites are not touched), `site/pwa.js` (registers it and shows a one-time "Add to Home Screen" tip in iPhone Safari), `site/icon-*.png`. When changing `sw.js` so that old saved copies must go, raise `CACHE` (`edison-app-v1`).

## Trading calendars (added November 2026)

Forecast target dates and the track record count real trading sessions. Weekends are skipped, and so are exchange holidays: the NYSE calendar (including Good Friday and the Saturday/Sunday observance rules) for stocks, ETFs and natural gas, whose CME settlements follow the same days; ICE closures (New Year's Day, Good Friday, Christmas) for Brent; none for currencies, spot metals and crypto. Checked against NYSE's published 2026-2028 calendar. Half-days (the day after Thanksgiving, Christmas Eve) count as normal sessions.

## Risk helper (added November 2026)

A card on each market page works out a position size so that hitting the stop costs a chosen share of your account. Everything runs in your browser; your inputs are remembered there and never sent anywhere.

- **Inputs:** account balance and currency (RON, EUR or USD; the USD rate is the ECB reference rate from frankfurter.dev, or type your own), risk per trade in %, buy or sell, entry (live price by default) and stop: 1, 1.5, 2 or 3 × the 14-session ATR (average daily range), the edge of the 1-day 90% range, or your own price.
- **Output:** size in lots (XTB steps of 0.01) or shares, the loss at the stop, the stop price, and the margin XTB asks of retail clients (10% commodities, 20% stock CFDs, 5% indices and gold, 3.33-5% currencies, 50% crypto). It also says how often a daily close moves that far against you, the model's expected move as a multiple of the risk, and warns about reports before the next close.
- **Lot sizes:** stock CFDs are 1 share per lot. NATGAS is confirmed from xStation (12 Nov 2026): 30,000 MMBtu per lot, minimum 0.005 lot, maximum 95, leverage 1:10, with its daily swap (long −0.042833%, short −0.021056% of the position value) shown as an overnight cost, and a warning before XTB's monthly rollover (next: 20 Nov 2026). Swaps and rollover dates change: update `XTB` in `site/index.html`. Other commodities (OIL: 100 barrels assumed) ask you to confirm in xStation (instrument → Specification → nominal value of 1 lot), because brokers differ by up to 30× here. Type your own value to change it.
- Not included: spread, overnight costs, gaps past the stop.

## Track record (added November 2026)

- **Published log:** once per trading day, just after the close (16:15 New York for stocks, 17:00 for NATGAS and Brent, 17:15 for currencies and metals, 00:00 UTC for crypto), the build writes down that market's 1, 3 and 5-day forecasts. Each is scored against the actual close 1, 3 or 5 sessions later. The page shows, per horizon: how often the direction was right, how often the close landed inside the 68% and 90% ranges, and the average miss compared with assuming no change.
- **Backtest:** the same price signals (trend, momentum, RSI, volatility) replayed on the stored daily history, without news. It shows straight away whether the ranges are sized right; it says nothing about the news reading.
- The log lives on the site itself (`site/data/h/<market>.json`), like the price history. Each build reads it back from the live site first. If it cannot be read, that build is **not deployed** (the run shows as failed, the site keeps its previous data and the next refresh retries), so the log is never overwritten with an empty one.
- A market that fails to build on a run now keeps its previous page data and log instead of dropping them.
- Removing a market from the watchlist ends its log.

## Overview table (added November 2026)

"All markets at a glance" under the watchlist: price, today's change, the model's lean and likely range for the selected horizon, the AI analyst's stance, RSI and the next scheduled event, one row per market. Click a row to open the market, click a column name to sort. A market is marked "Disagrees with model" when the analyst and the quant model point in opposite directions; the same warning appears on that market's analyst card.

## Events (added November 2026)

- Each market lists the scheduled releases of the next 9 days: the EIA natural gas storage report (Thursday 10:30 New York) for NATGAS, EIA oil inventories (Wednesday 10:30) for oil, Fed decision days (list `FOMC_DAYS` in `scripts/update.mjs`, update it once a year from federalreserve.gov), US inflation (CPI) and jobs report days for every market except natural gas (lists `CPI_DAYS` and `JOBS_DAYS`, from bls.gov/schedule; the build log warns a month before any of these lists runs out), and the next earnings date for US stocks (Nasdaq public data, once a day, best effort: it shows under Data sources whether the lookup worked).
- A forecast whose target close comes after one of these shows a notice, and the AI analyst is told about them.
- Ranges are not widened for events: on the past year's closes the EIA report days were not more volatile than other days, and there is no earnings history to measure yet.
- "Events and economic calendar" at the bottom of the page also embeds TradingView's free economic calendar.

## Calibration (November 2026)

Checked against the backtest on the five markets then on the watchlist (about 980 forecasts per horizon):
- **Likely range (68%)** held 69-70% of closes: left as is.
- **Wide range (90%)** held only 87-89%: widened from 1.645 to 1.75 volatility units (`Z90` in `scripts/update.mjs`), which gives 90.5% / 90.1% / 89.5% at 1 / 3 / 5 days.
- **Volatility estimate:** five alternatives (20-day, 60-day, two EWMA speeds, a mix) were compared; none was clearly better, so it is unchanged.
- **Drift factor (`DRIFT_K`):** the data fits 0.20 +/- 0.17, so 0.25 is unchanged.
- **Price signals** (trend, momentum, RSI) pointed the right way about 50-51% of the time: no measurable edge on this sample. Weights are unchanged for now. Each signal's right-direction rate is shown under it on the page, and every logged forecast now stores its signal values so the news signal can be judged once enough days are logged.

Re-run this check when the watchlist changes or after a few months of new data.

## Good to know

- Refresh timing: GitHub's own schedule is unreliable, so the `Refresh ticker` workflow starts an update every 5 minutes (a build takes ~30-60 s; repo variable `TICK_SECONDS` changes the interval, minimum 60). A 1-minute interval was tried on 12 Nov 2026 and GitHub Pages stopped publishing after ~3.5 hours, so 5 minutes is the tested setting. Each update also checks that the live site shows its data and fails the run if not. It runs ~5.5 hours, then starts a fresh copy of itself; every update also restarts it if it ever stops. To pause the site's updates, disable both `Refresh ticker` and `Update NATGAS forecast` on the Actions tab.
- The page shows how old its data is and warns if it's over 15 minutes.
- GitHub pauses scheduled workflows in a repo with no commits for 60 days. If that happens, click **Enable workflow** on the Actions tab (or push any small change).
- NATGAS and Brent prices come from CNBC's public quote feed (unofficial and free) plus a daily history the site keeps itself. If the feed stops answering, the page shows the last good price and flags it. Yahoo Finance is no longer called: it blocks GitHub's servers (HTTP 429). To try it again, add `USE_YAHOO: "1"` to the `env` block in `update.yml`.
- The trusted-outlet list and the keyword scoring live at the top of `scripts/update.mjs` (`TRUSTED`, `QUERIES`, `LEX`) — edit them to tune the model.
- Test locally: `node scripts/update.mjs` then serve `site/` (e.g. `npx serve site`).

Not financial advice.
