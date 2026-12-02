# Local `yt-dlp` Plugins Directory

Place custom `yt-dlp` plugin packages here so the recorder automatically loads them via `--plugin-dirs`.

Expected `yt-dlp` plugin layout:
```text
yt-dlp-plugins/
  my_plugin/
    yt_dlp_plugins/
      extractor/
        my_site.py
```

- Only load plugins from sources you trust (plugins execute Python code inside `yt-dlp`).
- Contents of this folder (except this `README.md`) are ignored by Git.
