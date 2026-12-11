#!/bin/bash
# Double-click (or run ./play.command) to start the game in your browser.
cd "$(dirname "$0")"
PORT=8123
(sleep 1; open "http://localhost:$PORT/") &
python3 serve.py $PORT
