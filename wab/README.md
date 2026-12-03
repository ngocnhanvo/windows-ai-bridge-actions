# Legacy Windows AI Bridge queue — retired

The public `wab/commands` / `wab/results` runtime path is retired.

Runtime commands now use the private `ngocnhanvo/windows-ai-bridge` repository with a Windows self-hosted GitHub Runner:

`ChatGPT -> private GitHub push -> LOCAL-RUNNER -> D:\HeThongs\local-agent\command.mjs -> Chrome CDP`

This public repository remains only for reviewed source/CI history. Do not use it to control the local machine.
