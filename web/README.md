# hw web API

The pages are in `static/`: `index.html` loads `desk.js` on wide screens and `phone.js` under 700 px, both on
`hw.js` (API client, polling, times, colours). `node --test tests/*.mjs` tests the shared client and history charts. `python3 dev/serve.py` serves
the pages on 127.0.0.1:8471 with made-up machines; `/dev/<scenario>` switches the scenario and `/dev/down` stops
the API answering.

`hw web` serves the owner's panel and this API on the machine's tailnet address, port 8470, with no password.
Every machine runs its own server (`hw-web.service`). Any of them shows the whole fleet: it reads its own state
directly and asks the others' servers for theirs. Code: `server.py` here; the state and edit rules live in `../hw`
(`machine_state`, `timeline`, `admin_change`, `admin_add`, `admin_drop`, `admin_undo`).

Units everywhere: times are epoch seconds (floats), lengths are seconds, `cpu` is cores, `ram`, `gpu` and `disk`
are GB (GiB). Show times in the machine's own zone with its `utc_offset`.

## Desktop layout

Click a machine name to minimize it into the fleet summary at the top. Click its row to expand it.
Summary minimizes every machine and Details expands them all. Each browser remembers the layout
for each dashboard address. New machines start expanded. Opening a search result or issue expands
the machine that owns the booking.

## Live disk I/O

Open History → Disk I/O for live read/write rates in MiB/s, device busy time and stalls on the selected
machine. The desktop drive grid shows I/O busy time rounded to the nearest whole percent.
Hover over a drive for more precision and current rates. An amber machine
name signals high I/O stalls on either layout.

The command and the first poll measure a quarter-second interval across all drives together.
Subsequent polls use the interval since the previous reading, up to 10 seconds.
A partition reports the activity of its whole device. Busy time measures
activity, so even a busy drive may have capacity left.

The 10-second I/O pressure figures show the percentage of time at least one task (some) or every active
task (all) was stalled on I/O. The panel highlights an all-task average of 10% or more. These readings are
advisory and never affect booking limits. Missing counters and older servers show dashes or unavailable.

History charts show device busy time and system pressure. Inspect a reading for read/write rates and
all-task pressure. These are snapshots taken every 10 minutes, so peaks between samples can be missed.

## Phone

Tap a machine to see available capacity, limits and measured use. The small numbers under each machine
show what is available to book now, including space on its home drive. Tap a resource or drive for
its 24-hour dial. Choose the destination in the booking editor. History opens the selected machine's last
six hours. Tap a chart to inspect a sample or choose Recent runs for actual and requested resources.

## Storage

The panel shows the home drive and each cold drive from `machines.json` separately, such as NVMe SSD and Media HDD. Each column shows
what is still available to book now, the booking limit and I/O busy time. Hover for actual free space, total capacity,
bookings and headroom. Use the drive menu on an open booking to move the reservation. This changes only
the booking. A running job stays on its destination. Keys 4, 5 and 6 select the three booking charts.

Moving a booking does not move files. After selecting an HDD, pass the job's receiving folder with
`hw run --disk-path` or run from the project folder on that HDD. This keeps other jobs' writes out of its measurements.

History shows free space on each drive. Older samples have no HDD readings, so the charts leave those times
blank. The demo server's `/dev/drives` scenario has examples on all three drives.

## History

Choose History (`t`) for the selected booking's machine, or click a machine's small charts for its last six hours.
Use the arrows to move by 6 hours, 24 hours or 7 days. The date picker jumps to a day in machine time.
Latest returns to the most recent window. The view stays on the chosen times while the dashboard refreshes.

Hover to compare readings across charts. Click to pin one, then use the left and right arrow keys to step through
samples. Changing the window size keeps a pinned sample in view. Click a peak or disk low to jump to it.
The charts leave gaps when samples are more than 16 minutes apart. Averages use only recorded values.

Recent runs (`f`) shows up to 50 finished runs per responding machine. Search by run, machine or owner, or filter
for failures. Click a run to open its time window. In Usage, selecting a run shades its time on the charts.
The table compares actual and requested amounts for the whole run, even if only part overlaps the window.

## Endpoints

| Method and path | What |
|---|---|
| `GET /api/state?hours=N` | The fleet: `{now, owner, local, machines}` |
| `GET /api/history?machine=NAME&start=S&end=E` | Saved hardware samples and finished runs for one machine |
| `GET /api/local?hours=N` | This machine's state only (what the other servers and the `hw` command call) |
| `POST /api/machines/<name>/create` | Add a booking owned by the owner |
| `POST /api/machines/<name>/change` | Change a claim by id |
| `POST /api/machines/<name>/drop` | Drop a claim by id |
| `POST /api/machines/<name>/undo` | Undo the last create, change or drop on that machine |
| `GET /<path>` | Static files from `static/`; `/` is `static/index.html` |

`hours` is the horizon of windows and timelines, 1 to 336 (14 days), default 72. It works on the POST paths too,
for the state that comes back.

### `GET /api/history`

`start` and `end` are whole epoch seconds. The window includes the start, excludes the end and spans at most
seven days. There is no age limit beyond what the machine has saved. Omit `machine` for the local server.
A remote request goes only to the named machine.

The response contains `host`, `oldest` (earliest saved sample or run start, null if neither exists), `samples`
and `runs`. Samples include `t`, `load`, `ram_free`, `gpu_used`, `gpu_agents`, `disk_free` (home) and, when
recorded, `drive_free` (other drives by mount point), `drive_io` and `io_pressure` (as in `live`). Missing drives have no entry. The sampler
records five-minute CPU load. The desktop derives used RAM from the current total and uses the machine's
current UTC offset for dates. Runs use the state format below and include every finished run overlapping the
window, including runs older than the last 50.

The desktop reuses dashboard data for recent windows when the state contains the full range. If a machine
is running an older service or history cannot be fetched, the panel labels the limited data and offers a retry.

### `GET /api/state`

```
{
  "now": 1797011632.9,          server time
  "owner": "sam",                who the panel acts as: the first `user` in machines.json, else "owner"
  "local": "workstation",        the machine that answered
  "machines": {"workstation": <state>, "homeserver": <state> or {"error": "homeserver did not answer: ..."}}
}
```

Machines come in `machines.json` order with the answering machine first. A machine that does not answer within
about 2 seconds, or answers something other than a machine state, appears as `{"error": text}`; the reply is
never held longer for it. Each state is cached for about 2 seconds, and a write clears the cache, so polling
every few seconds from several pages is cheap.

### Machine state

| Field | Meaning |
|---|---|
| `host` | machine name |
| `now` | when this state was measured |
| `utc_offset` | the machine's offset from UTC now, seconds (UTC-3 is `-10800`) |
| `horizon` | `[start, end]` that `windows` and `timeline` cover; start is `now` |
| `fits` | one line from machines.json: what the machine is good for |
| `total` | hardware: `{cpu, ram, gpu}`; `gpu` is 0 without a GPU |
| `free` | measured free now: `cpu` is cores minus the 1-minute load, `ram` is available memory, `gpu` is free VRAM |
| `live` | `{load, ram_free, gpu_used, gpu_agents}`: the same measures in the form `samples` uses; `gpu_agents` is VRAM held by this user's processes (the agents) |
| `live.drive_io` | by mount (`home` or the drive's mount path), `{read_mib_s, write_mib_s, busy_pct}` when the device counters are available |
| `live.io_pressure` | optional `{some, full, high}` from Linux I/O pressure. `some` and `full` are 10-second percentages, `high` means `full >= 10` |
| `drives` | `disk` for home plus `hdd1`, `hdd2` in the order of configured cold folders. Each has a `label`, a `mount` and the fields below. Offline drives have only their label, mount and `offline: true` |
| `disk` | home disk: `{free, total, keep_free, promised, low}`; `promised` is what booked jobs may still write; `low` is true when `free - promised < keep_free` |
| `presence` | `{user, here, usual_online, away_today, bookable_away}`: `user` from machines.json or null; `here` is true when they are logged in at the machine now (null without a user); `usual_online` the raw entries like `"mon-fri 18-23"`; `away_today` text like `"14:00-18:00, 23:00-10:00"` for the next 24 h; `bookable_away` the ceiling `{cpu, ram, gpu}` while they are away |
| `timeline` | per resource, see below |
| `claims` | every live claim, see below |
| `unbooked` | heavy processes nobody booked: `[{name, cpu, ram, gpu, since}]`; `name` is the systemd unit or scope, `cpu` cores on average since `since` |
| `runs` | the last 50 finished runs, oldest first, see below |
| `samples` | rows of `samples.jsonl` from the last 32 h (every 10 min when `hw-sample.timer` is on): `{t, seat, idle, locked, screen_on, gpu_used, gpu_agents, load, ram_free, disk_free, drive_free, drive_io, io_pressure}` |
| `undo` | `{what, at}` for the change that undo would revert next on this machine, or null |

### Timeline

`timeline` has `cpu`, `ram`, `gpu` and each online drive, each a list of segments that cover the horizon without gaps:

```
{"start": t0, "end": t1, "booked": 9.5, "ceiling": 13.5, "total": 16.0}
```

- `booked`: everything held in that span. A job and a booking with the same name and owner count as the larger
  of the two, not their sum (the job runs inside its booking). This is the rule `hw` itself uses to refuse jobs,
  so colour overbooking from these numbers and do not add claim amounts up in the page.
- `ceiling`: what is bookable then. It is the hardware minus what is kept back for the desktop, which is more
  while the user is at the machine (their login session for the next hour, their usual hours after that).
- `total`: the hardware.
- Overbooked means `booked > ceiling`; beyond the hardware means `booked > total`.
- Each drive counts only claims on that filesystem. `booked` counts outstanding writes in that span
  (`disk - written`, at least zero). `ceiling` is current free space minus headroom, floored at zero.
  `total` is current free space. Finished writes are already reflected in the free space.
- Jobs past their end still hold 15 minutes past now, as in `hw`.

Adjacent segments with equal numbers are merged.

### Claims

A claim is a booking, a daily booking or a running job. Fields:

| Field | Meaning |
|---|---|
| `id` | 8 hex characters; what change and drop take |
| `name`, `owner`, `note` | `owner` is `thread <id>` for agents, a user name for the owner |
| `kind` | `booking`, `daily` or `job` |
| `start`, `end`, `secs` | one-off window; for a job `start` is when it really started and `end` when it expects to end |
| `daily` | `HH:MM` for daily bookings, machine local time; their window repeats every day for `secs` |
| `cpu`, `ram`, `gpu`, `disk` | estimated requirements. `disk` is peak extra space needed at the destination, including temporary copies |
| `disk_target` | key in `drives`, or `other` for an untracked filesystem |
| `disk_mount` | `home` for the home filesystem, otherwise the receiving drive's mount point. Only home bookings reduce the home disk figure |
| `windows` | `[[start, end], ...]`: every whole window that overlaps the horizon, so the first and last can cross its edges (daily bookings have one per day) |
| `created` | when it was booked |
| `host` | the machine it was booked on |
| `job`, `unit`, `cgroup`, `pid`, `pidstart`, `cmd`, `disk_path`, `written` | job details when present: `pidstart` is when `pid` started (so a reused pid is not mistaken for the job), `written` is GB written so far |
| `use` | jobs only: `{cpu, ram, gpu, written}` measured now (`cpu` is cores on average since the start) |
| `over_ask` | jobs only: true when it uses more GPU (by 0.5 GB) or RAM (by 20 % plus 1 GB) than it asked |
| `overdue` | jobs only: true when it runs past its `end` |
| `changed` | `{by, at, was}` when someone other than the owner of the claim changed it; `was` holds `start, end, secs, daily, cpu, ram, gpu, disk, disk_path` from before the first such change |
| `changed_text` | the same in words, as `hw` prints it on the claim's line: `changed by sam Dec 11 14:02, was 00:00 for 12h`; empty when not changed |

To pair a job with its booking, match `name` and `owner`.

### Runs

```
{"name", "owner", "start", "end", "secs", "exit", "used": {cpu, ram, gpu, disk}, "asked": {cpu, ram, gpu, disk}, "asked_secs", "disk_mount"}
```

`used.cpu` is cores on average over the run. `used.ram` and `used.gpu` are peaks. `used.disk` measures growth
of the destination folder at completion. `disk_mount` is null when no destination was recorded, including older runs.
`exit` is the command's exit code (negative for a signal).

## Writes

Every write is a `POST` with `Content-Type: application/json` and a JSON object body. A write to another
machine's name is passed on to that machine's server. The answer is:

```
{"ok": true, "did": "changed llm-bench", "machine": "workstation", "undo": {what, at} | null, "state": <fresh machine state, or null>}
```

`undo` is the undo entry this write added (null when it changed nothing, and for an undo). `state` is null when the change was saved but the state could not be read after it; the next poll brings it.

Writes are soft like the rest of `hw`: none is refused for lack of room. Overbooking shows in the timeline.

### create

`{name?, start? | daily?, secs, cpu?, ram?, gpu?, disk?, disk_target?, note?}`

- The booking is owned by `owner` from `/api/state`.
- `name`: 1 to 64 letters, digits, `.`, `-`, `_`, starting with a letter or digit. Left out, a free one like
  `sam-1` is picked. A name the owner already uses for a booking on that machine is refused (409).
- `start` (epoch) or `daily` (`HH:MM`), not both. Neither means now.
- `secs` is required: 60 or more, at most 86400 for a daily booking.
- A start or end more than a year from now, either way, is refused.
- `disk_target` defaults to `disk`. Use the key of an online drive. The server resolves the destination.
- Amounts default to 0; at least one must be above 0.
- `note`: text, 300 characters at most.

### change

`{id, start?, daily?, secs?, cpu?, ram?, gpu?, disk?, disk_target?, name?, note?}`. Only the fields given change.

- `disk_target` moves a booking to an online drive. Running jobs reject drive changes.
- `start` moves a one-off booking; `secs` is its new length (end is `start + secs`).
- A daily booking moves by `daily`, not `start`.
- `daily` (`HH:MM`) on a one-off booking makes it daily; its `secs` must then be 86400 or less. `daily: null`
  with a `start` makes a daily booking one-off. Either is one write and one undo; a running job has no `daily`.
- A running job's `start` is a fact: sending it unchanged is fine, a different value is refused. Its `secs`
  (counted from its start) and amounts can change. A new `secs` cannot put its end before now; an overdue job's
  amounts can still change.
- A one-off booking cannot be changed to end before now; drop it instead.
- A new `start` or `secs` that puts the start or end more than a year from now, either way, is refused.
- `name` and `note` change only on the owner's own bookings, with the same rules as in create.
- Changing a claim owned by someone else adds `changed` to it, so the agent that owns it sees who changed it and
  what it was.

### drop

`{id}`. Drops a booking or a job's claim. A running job is never stopped; it just runs unbooked.

### undo

`{at?}`. Reverts the last create, change or drop made through this API on that machine, using a short list (20) of
before-images the server keeps in memory. It is lost when the server restarts. With `at` (the `undo.at` a write
answered), the undo is refused (409) when the last change on that machine is a different one, and that change
stays on the list. Undo is refused (409) when the claim changed again since, for example an agent extended it or
it ended. Undoing a drop is also refused (409) when the dropped booking has ended or the dropped job has exited
since, or when the booking's owner has booked the same name again. Undoing a rename is refused (409) when the
owner has booked the old name again. Otherwise a refused entry is discarded, and the next undo goes one step
further back. With nothing left it answers 409 `nothing to undo`. The `undo` field of a
machine's state says what the next undo would revert.

## Errors

Every error is `{"error": "one plain line"}` with a status:

| Status | When |
|---|---|
| 400 | bad input: a negative, non-finite or non-number amount, an amount over 1000000, all amounts zero, `secs` under 60, a daily booking over 24 h, a new `start` or `secs` that puts the start or end more than a year from now, a bad `HH:MM`, an unknown field, a body that is not a JSON object, `hours` out of range, invalid history window |
| 403 | an `Origin` header that does not match `Host` |
| 404 | unknown id, machine or endpoint; a static file that does not exist |
| 409 | a name the owner already uses, nothing to undo, undo after a later change or with an `at` that is not the last change, undo of a drop after the booking ended, the job exited or the name was booked again, undo of a rename after the old name was booked again |
| 411, 413, 415 | no `Content-Length`, a body over 64 KB, a write without `Content-Type: application/json` |
| 421 | a `Host` header that is not one of this machine's names (hostname, tailnet IP, tailnet DNS name, the bound address) |
| 500 | the usage log could not be read, or the write failed on the machine for another reason; an undo entry is kept |
| 502 | the other machine could not serve history, did not answer a passed-on write, or answered something other than a JSON object |

## Safety

No password, so the server relies on where it listens and on the headers: it binds to the tailnet address only
(`--bind` overrides; `hw web` exits when it finds no tailnet address), refuses any `Host` that is not its own
(against DNS rebinding), and takes writes only as `application/json` with a matching or missing `Origin`, so a
web page elsewhere in the owner's browser cannot change bookings. Bodies are capped at 64 KB, no request data
reaches a shell, and static files cannot be served from outside `static/`.
