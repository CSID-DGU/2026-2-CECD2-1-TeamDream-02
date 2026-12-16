# How `boards/` relates to last semester's repository

`boards/` is a git subtree of https://github.com/CSID-DGU/2026-1-CECD1-3-TeamDream-02, branch `main`, added at
`73b7d0b` with its full history (no squash). It holds the firmware of both boards (`firmware/`), the ingest server
(`server/`) and the Yocto images (`yocto/`). `firmware/src/control.rs` and this file were added here and do not exist
in the old repository.

## Updates

Bring in new commits, from the root of this repository with a clean working tree:

```
git subtree pull --prefix=boards https://github.com/CSID-DGU/2026-1-CECD1-3-TeamDream-02.git main
```

Send changes made here back for a release: `git subtree split --prefix=boards -b boards-out`, then push that branch
to the old repository and open a pull request there.

## Releases stay in the old repository

- GitHub runs only the workflows in `.github/workflows` at the root of a repository. The two in
  `boards/.github/workflows` do nothing here: a tag pushed to this repository builds and publishes nothing.
- The two boards on site read the latest release of the old repository every hour and install it when its build number
  is higher and its signature matches. That address, the signing key (a secret of the old repository) and the running
  build number all belong to the old repository. Moving releases here needs a firmware update that changes the
  address on boards that can no longer be reflashed, so it waits until there is a reason and a way back.
- For the same reason a `fw-v*` tag in the old repository reaches the boards in the station. Merging
  `servo control` there changes nothing on site until such a tag is pushed.

## Command link (`servo control`)

The dashboard (`radon-monitoring/`) plans when the fan should run. `servo control` can pass that plan to the press
command the servo logger already has.

**Status: the team is not authorised to operate the fan on site (현장 설비 조작 승인 전이므로 실제 환풍기는 움직이지
않는다). The link is implemented and tested on a PC only. It is not in a release, not on the boards, and the servos
have never pressed a button on site.** Three switches keep it off, and all three have to be changed:

1. Board: without `/etc/cse/control.conf` the program exits with a message.
2. Board: with the file it is still a dry run, which compares and reports but never presses, unless the file says
   `dry_run=false`.
3. Dashboard: while `COMMAND_LINK` is not `on`, it answers `"fan": null`, which means do nothing.

Every 30 s it sends `GET /api/command` with the header `Authorization: Bearer <BOARD_TOKEN>` and gets
`{"mode","fan":true|false|null,"issued_ms","valid_until_ms","id"}`. The state of the run lamp comes from the
logger's last record. Results go to `POST /api/command/ack` as
`{"id","result":"pressed"|"already"|"dry_run"|"refused"|"failed","lamp":[..],"at_ms"}`: every press, and otherwise
each new result once per command.

It asks the logger for one press only when the lamp differs from the command and:

- the command is at most 5 minutes old and not past `valid_until_ms`;
- the lamp state is known and was recorded in the last 150 s;
- the last press was at least 10 minutes ago and there were fewer than `max_presses_per_day` in the last 24 hours;
- fewer than two presses in a row went without a lamp change. After the second one it reports `failed` and stops, also
  across restarts, until someone has checked the panel and run `servo control resume`.

Which servo is on 운전, which is on 정지 and which light cell sees the 운전 lamp has no default and must be in the
configuration: `firmware/deploy/control.conf.example`. The unit `firmware/deploy/units/servo-control.service` is for the
Raspbian layout and no script installs it; on the Yocto image the user is `cse` and the program is
`/var/lib/cse-ota/current/servo`.

Before the first real press: the operator's permission, a press position found on the real buttons with
`servo press N US`, and an answer to what switches the fan today: the lamp records show it stopping four times a day for
about an hour, and the link must not work against that.

Tests need the host target, since `firmware/.cargo/config.toml` defaults to the board's ARMv6:
`cargo test --target x86_64-unknown-linux-gnu`.
