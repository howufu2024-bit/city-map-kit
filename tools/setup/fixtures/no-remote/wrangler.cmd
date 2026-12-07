@echo off
rem no-remote interceptor (phase 6 plan 3.5): append one line to the log and exit 97.
if defined NO_REMOTE_LOG (set "LOG=%NO_REMOTE_LOG%") else (set "LOG=%TEMP%\khmap-no-remote.log")
echo wrangler %*>>"%LOG%"
echo remote command blocked: wrangler %* 1>&2
exit /b 97
