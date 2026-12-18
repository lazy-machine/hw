# hw

Run `hw` to see who's using the GPU, who booked the next hour and whether
another machine has room for your build. Coding agents sharing a Linux
account can book CPU cores, RAM, GPU memory and disk space.

Bookings are soft. If a job won't fit, `hw run` exits with code 3 before
launch and suggests a free slot when possible. Once a job starts, `hw`
records and reports usage. It never limits, stops or kills the job.

![The web panel with two example machines: free CPU, RAM, GPU memory and disk, with running jobs and bookings on a timeline](docs/dashboard.png)

## Install on one machine

Local bookings need Linux and Python 3 (standard library only).
No config file, systemd or Tailscale required.

```bash
git clone https://github.com/lazy-machine/hw.git
cd hw
./install.sh
~/.local/bin/hw
```

The installer links the command and systemd user units to this checkout.
Keep it in place and put `~/.local/bin` on your agents' `PATH`.

GPU memory readings require AMD's driver. `hw` picks the card with the
most VRAM (at least 4 GiB). Nvidia and Intel cards show as `no GPU`.
Issues and pull requests for both are welcome.

## Run a job

```bash
hw run app-build --cpu 6 --ram 8 --for 30m -- make -j6
hw log app-build
```

`hw run` books, runs and measures the build. `hw log` compares usage with
your estimate. Next time, `hw run app-build -- make -j6` can reuse those
measurements. See `hw help` for advance bookings and other commands.

## Tell your agents

Paste this into `AGENTS.md` or `CLAUDE.md` so agents know when to use `hw`.

```text
Before heavy jobs, check capacity with hw. Use hw run for jobs that
- use more than 2 GB of GPU memory,
- use more than 4 cores or more than 8 GB of RAM for over 10 minutes, or
- write more than 10 GB to disk.
Skip hw for lighter jobs. See hw help for flags.
For --disk, book peak extra space including temporary copies.
Set --disk-path to the receiving folder. Check space with hw disk.
```

CLI bookings show the T3 Code thread ID when available, otherwise the
user name. `HW_OWNER` overrides both. An explicit `--owner` takes priority.

## Add another machine

**The web panel has no password.** It listens on the Tailscale address by
default. Anyone who can reach it can see and change bookings across the
fleet. Each person should run their own fleet on their own tailnet.

1. Repeat the HTTPS install on the new machine. No GitHub login is needed.
2. Copy the [example fleet](machines.example.json) on first setup. Replace
   the fictional hosts and give every machine the full list, including itself.

   ```bash
   mkdir -p ~/.config/hw
   cp -i machines.example.json ~/.config/hw/machines.json
   ```

   Use each machine's exact hostname (what `hostname` prints there) as its
   key. Each machine looks the others up in `tailscale status` by that name
   and reads them at their Tailscale address on port 8470, so MagicDNS does
   not need to work everywhere. If Tailscale lists a machine under another
   name, the key must still resolve to its Tailscale address.
3. With Tailscale connected, enable the systemd user units on each machine.

   ```bash
   systemctl --user enable --now hw-web.service hw-sample.timer
   ```

   On a server nobody stays logged in to, also run `loginctl enable-linger`.
   Otherwise the panel and timer stop at logout.

   The optional timer records machine and user activity every 10 minutes.
   The panel reads its host list at startup. After edits, run
   `systemctl --user restart hw-web.service` wherever it's already running.
4. Run `hw` to check that all hosts answer. Open `http://<name>:8470` on
   any host for the fleet view. See the [panel and API guide](web/README.md).

Without systemd, run `hw web` manually. For a local panel without Tailscale,
run `hw web --bind 127.0.0.1`.

## Machine settings

`HW_CONFIG` overrides `~/.config/hw/machines.json`. Each host entry can be
`{}` or include these fields.

- `user` names the desktop user. `hw` checks their login session for the
  next hour and uses `usual_online` for later bookings.
- `reserve.online` and `reserve.offline` hold back CPU cores and GB of RAM
  and GPU memory while the user is present or away.
- `disk.label` names the home drive. `disk.keep_free` sets how many GB
  to keep free. `hw disk` lists `disk.cold` folders for rarely used files
  and prints `disk.advice`.
- `fits` tells agents what the machine is good for.

## Update

Run `git pull` in each checkout, then `systemctl --user restart hw-web.service`
if you use the service.

## Tests

The web client tests need Node.js.

```bash
python3 -m unittest test_hw.py test_web.py && (cd web && node --test tests/*.mjs)
```

[MIT license](LICENSE)
