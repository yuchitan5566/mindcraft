# Mindcraft chat room

A hackathon demo. People join a web chat room under their own names and send messages to an AI agent that lives in a Minecraft world; the agent responds by acting in the game.

This repository is the backend: a fork of [mindcraft](https://github.com/mindcraft-bots/mindcraft) (original documentation in [README.upstream.md](README.upstream.md)). The real chat room frontend is a separate project built by a teammate; `../mindcraft-chat` is only a local test frontend.

## How the pieces fit

```
Chat room frontend (teammate's)      Built-in web UI (admin)
            │                                 │
            └──────────── socket.io ──────────┤
                                              ▼
                              Control server (MindServer)
                                              │
                                              ▼
                              AI agent ── Gemini
                                              │
                         Simulated world  or  Minecraft server
```

## Decisions

**One AI agent runs at a time.** Chat room messages therefore never name an agent; the control server delivers them to the running one.

**The chat room carries only people's messages.** Agent replies are not sent to chat room clients; only the admin web UI shows them.

**Local development uses a simulated world.** No Minecraft game or server is installed on development machines, and running third-party server code locally was ruled out. The simulation replaces only the agent's Minecraft connection and keeps changing like the game, so the AI sees a believable, moving world; actions in the world fail.

**Everything stays on localhost.** The control server has no login, so anyone who can reach it controls the agent. Only the built-in web UI and the origins listed in settings may connect from a browser.

**Gemini is the AI model.** The team's API key is for Gemini.

**Node 22, mineflayer 4.33.0, committed lockfile.** The original project warns that Node 24 and newer may break its native dependencies and builds its Docker image on Node 22; its bundled patch for mineflayer applies only to 4.33.0. The lockfile keeps every install on the same versions.

**Vision features, research scripts and the Python wrapper are removed.** The vision packages needed a native build that failed on current macOS, and the demo does not use them. The research scripts were unused and included an upload to Amazon S3.

## License

MIT, same as the original project (see [LICENSE](LICENSE)).
