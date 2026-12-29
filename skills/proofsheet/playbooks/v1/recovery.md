# Recovery (playbooks v1, CLI 0.1.0)

## New turn or new thread

```sh
proofsheet resume --review ID --claim
```

This starts a stopped service, takes the free lease and prints a new handle with
the outstanding items, including acknowledged unfinished ones. Before repeating
any external action, check whether it already happened.

## Lost or uncertain response

An `ack` or `reply` that ends with `uncertain` or `unavailable` may have been
stored. Run the same command again with the same content: the CLI reuses its
saved operation ID. `status` and `resume` list these as `pendingOperations`.
After a new claim, use the new handle and keep the content unchanged.

## Service

| Symptom | Action |
| --- | --- |
| `service_stopped` | `proofsheet resume --review ID` (starts it). Restart ends all leases. |
| `lease_lost` | `resume --claim` and reconcile before writing. |
| `service_settings_differ` | `proofsheet stop`, then run the command again. |
| `port_in_use` | Another process has the saved port. Tell the owner; do not kill it or silently change ports. |
| Link expired or used | `proofsheet link --review ID`. The review and saved feedback are unchanged. |
| `start_failed`, `start_timeout` | Run `proofsheet server` in the foreground to see why. |
| `corrupt_state`, `insecure_state_root` | Inspect the named path. Do not delete review data. |

`proofsheet stop` stops only the authenticated service of this state root. Never
kill by PID, name or port. The service exits by itself after 30 idle minutes with
no open reviews or clients.

State lives in `~/.proofsheet` (`PROOFSHEET_HOME` overrides it). Keep it local,
not cloud-synced, and private. Its path must be short enough for a Unix socket.

Exit codes: 0 success, 2 usage or invalid, 3 denied, 4 conflict or ended, 5
unavailable or uncertain, 6 incompatible protocol.
