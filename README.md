# Minecraft server status site

A small website for a Minecraft (Java) server:

- **Live status**: online/offline, MOTD in Minecraft colours, version parsed from the MOTD
  (e.g. `PaperMC 1.21.11`), players online and names, ping and server icon.
- **File manager** (password protected): upload, list and delete files in folders such as
  the server's `plugins` folder.
- **Public downloads**: folders marked `public` appear on the front page so friends can
  download client mods, resource packs and other files.

## 1. Put it on GitHub

```bash
git init -b main
git add .
git commit -m "Initial commit"
gh repo create mc-status-site --public --source=. --push
```

(Or create the repo on github.com and `git remote add origin … && git push -u origin main`.)

Every push to `main` runs `.github/workflows/docker.yml`, which builds the image and publishes it to
`ghcr.io/<your-github-username>/mc-status-site:latest`.

**After the first build, check that the image is public.** GitHub can create new images as private even
when the repo is public. Go to GitHub → your profile → Packages → mc-status-site → Package settings →
Change visibility → Public. You only have to do this once. Unraid can then pull the image without logging in.

## 2. Run it on Unraid

Docker tab → **Add Container**:

| Field | Value |
|---|---|
| Name | `mc-site` |
| Repository | `ghcr.io/<your-github-username>/mc-status-site:latest` |
| Network | `bridge` |
| Port | container `8080` → host e.g. `8080` |
| Path | container `/data/plugins` → host `/mnt/user/appdata/<minecraft>/plugins` |
| Path | container `/data/downloads` → host `/mnt/user/appdata/mc-site/downloads` |
| Variables | see the table below |

For the variables, use "Add another Path, Port, Variable…" and pick **Variable**.

Open `http://<unraid-ip>:8080`.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `MC_HOST` | `localhost` | Address the container uses to reach the Minecraft server (usually your Unraid IP) |
| `MC_PORT` | `25565` | Minecraft port |
| `MC_PUBLIC_ADDRESS` | MC_HOST | Address shown to players ("join at …") |
| `SITE_TITLE` | `Minecraft Server` | Page heading |
| `MC_MOTD` | – | MOTD shown when the server is offline, so the version still appears |
| `UPLOAD_PASSWORD` | – | Admin password. **Uploads are disabled if not set** |
| `UPLOAD_DIRS` | `plugins:/data/plugins,mods:/data/mods,downloads:/data/downloads:public` | Folders as `name:/container/path[:public]`, comma separated |
| `MAX_UPLOAD_MB` | `200` | Max size per file |
| `ALLOWED_EXTENSIONS` | `.jar,.zip,.mrpack,.json,.yml,.yaml,.toml,.properties,.txt,.cfg,.conf` | Allowed file types |
| `STATUS_CACHE_SECONDS` | `15` | How often the Minecraft server is actually pinged |

Only add a path mapping for each folder you list in `UPLOAD_DIRS`. Unmapped folders are
created inside the container and their files are lost when the container is updated.

### File permissions

The container runs as uid/gid `1000`, the same user as the popular `itzg/minecraft-server` image.
If your Minecraft files are owned by `nobody:users` (99:100), set **Extra Parameters** to `--user 99:100`
(Advanced View in the Unraid container form).

## 3. Updating

1. Change code and `git push`.
2. Wait for the GitHub Action to finish (Actions tab, about 1–2 min).
3. On Unraid: Docker tab → **Check for Updates** → **apply update**.
   To update automatically, install *Watchtower* or the *Auto Update Applications* plugin from Community Apps.

## Notes

- PaperMC uses **plugins** (`plugins/` folder). Mods (Fabric/Forge) don't run on Paper. A `mods` folder
  is only useful for a modded server, or as a public `downloads` folder for client-side mods.
- New plugins only load after a server restart.
- If you expose the site to the internet, put it behind a reverse proxy with HTTPS
  (e.g. Nginx Proxy Manager or a Cloudflare Tunnel). Otherwise the admin password is sent in plain text.
- Run locally without Docker: `npm install && MC_HOST=… UPLOAD_PASSWORD=… npm start`.
