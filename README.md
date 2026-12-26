# Market watch

Runs the refreshes of the Edison Trade market watch and hosts the site (GitHub Pages). The code is private: the workflows here fetch it with a read-only key. While the site is password-locked, its data files are published encrypted.

- `watchlist.json`: the markets shown on the site. Changes made in the app are kept encrypted on Cloudflare and go on top of this file. It can still be changed through an issue (the **Watchlist change** workflow); only the repository owner's requests count.
- **Update NATGAS forecast** builds and publishes the site every 5 minutes, always from the newest code. **Refresh ticker** starts it, and **News watcher** checks the news every minute.
- **Settings > Secrets and variables > Actions** holds the API keys, the notification key, the site password and `CODE_KEY` (the private half of a read-only deploy key on the code repository).
- The logs here are public, so `bin/quiet.sh` shows only which markets were built, plus warnings and errors.
- The `site-data` branch holds the newest data files. The page and the next build read them.

The jobs are live only while this repository is called `Trading`. Under any other name it is a test copy: no schedule, no notifications and no Cloudflare uploads. **Update NATGAS forecast** can then still be started by hand.
