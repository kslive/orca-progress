# Progress on paired Macs

To see a run from another Mac in **Все Маки**, that Mac must be paired with Orca and expose the Progress worker.

## On the Mac sharing its data

1. Connect the two installations using Orca’s remote server settings. Keep the pairing link private. Confirm the connection with `orca environment list --json`.
2. Clone this repository on the sharing Mac. Use a clean, reviewed checkout at the same release as the viewing Mac.
3. In the checkout, run the following commands.

```sh
git switch --detach v1.0.0
orca plugin validate . --json
orca plugin dev load "$PWD" --json
```

Review the access request and use Orca’s exact approval command if you accept it. The remote plugin key should be `local.progress`. Keep the folder in place. Orca can run later changes to an approved development folder, so restrict write access and review updates before changing the checkout.

## On the viewing Mac

Open **Прогресс → Все Маки** and check the host label. The viewing Mac can use a normal Git installation. The sharing Mac needs a development folder because Orca’s `plugin dev request` accepts only development workers.

A missing host or run can mean the remote worker is unavailable. Check pairing and the loaded folder before reopening the panel. File previews require the source file to remain accessible on the sharing Mac.

For two-way sharing, follow the sharing instructions on each Mac. Avoid running multiple copies on one host. To stop sharing through this worker, use `orca plugin dev unload local.progress --json` on the sharing Mac.
