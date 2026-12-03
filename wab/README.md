# Windows AI Bridge Actions queue

ChatGPT writes one validated WAB command envelope to `wab/commands/<id>.txt`. That push creates a **Windows AI Bridge command** Actions run.

The Windows AI Bridge running on the owner's PC polls this public queue over outbound HTTPS and writes only the sanitized result to `wab/results/<id>.txt`. The Actions run waits for that result and prints its status/code.

Closing the local Bridge CMD means commands are not executed. Do not place passwords, tokens, cookies, customer records, or arbitrary shell commands in this directory.
