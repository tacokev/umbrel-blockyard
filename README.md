# Blockyard: Minecraft hosting for umbrelOS

A community app store for umbrelOS with one app, **Blockyard**. It's a Minecraft
Java and Bedrock server panel in the style of paid game-hosting dashboards.

## Install on your Umbrel

1. Open the umbrelOS **App Store**, click the **⋯** menu (top right), and choose
   **Community App Stores**.
2. Paste `https://github.com/tacokev/umbrel-blockyard` and click **Add**.
3. Open **Tacokev's Apps** and install **Blockyard**.

## What it does

- Java servers: Paper, Vanilla, Fabric, Purpur, Forge or NeoForge, at any
  version they publish, picked from a list (the right Java runtime is picked
  for you).
- Plugin, mod and datapack store: search Modrinth and install with one click.
  The server downloads them, and what they depend on, when it restarts.
- Live map: BlueMap's 3D map for Java servers; a top-down map drawn by the
  Blockyard add-on for Bedrock servers. Java maps can be shared with friends
  through a public Cloudflare link, with no router setup.
- Bedrock servers (the official Bedrock Dedicated Server, emulated on ARM).
- Crossplay: Geyser and Floodgate on Paper, Purpur or Fabric, so Bedrock
  players can join Java servers.
- Live console with command history; CPU, memory, player and uptime stats.
- Players: whitelist or allowlist, op/deop, kick, ban and pardon.
- Settings editor (game mode, difficulty, MOTD, PvP, view distance, seed,
  world type, ports, RAM and more), applied on restart.
- File manager with upload, download and an in-browser text editor.
- World import: upload a zip of a Java world or server folder, including
  exports from other hosts.
- Backups: create, download and restore. A safety backup is made before every
  restore.
- Shows the LAN and Tailscale addresses players connect to.

## How it works

The panel is a dependency-free Node.js app (`tacokev-blockyard/dashboard`) that
runs on the stock `node:22-alpine` image, so there's no image to build or
publish. It talks to Docker through the socket and runs each game server as a
sibling container (`blockyard-<id>`) from
[`itzg/minecraft-server`](https://github.com/itzg/docker-minecraft-server) or
[`itzg/minecraft-bedrock-server`](https://github.com/itzg/docker-minecraft-bedrock-server).
Server files live in the app's `data/servers/<id>` folder, and backups live in
`data/backups/<id>`.

Default ports: the standard Minecraft ports, Java TCP **25565** and
Bedrock/Geyser UDP **19132**. Extra servers get the next free port. Don't run
Blockyard alongside another Minecraft app that uses the same ports, such as
Crafty Controller.

> **Before uninstalling:** delete your servers from inside Blockyard. Game
> server containers are created by the panel, not by umbrelOS, so umbrelOS
> won't remove them on its own.
