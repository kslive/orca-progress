**English** · [Russian](SETUP-OTHER-MACS.ru.md)

# Progress on paired Macs

Progress groups local and remote runs in **All Macs** inside Orca. Repeat the sharing setup on every Mac whose runs you want to follow.

The viewing panel uses its own language preference. Chat content and Mac names keep their original spelling.

## On the Mac sharing its data

1. Connect this Mac to the viewing Mac in Orca’s remote server settings. Keep the pairing link private. Confirm the connection with `orca environment list --json`.
2. Clone this repository on the sharing Mac and review the release you plan to use.
3. In the checkout, run the following commands. Use a separate, clean folder with no edits.

```sh
git switch --detach v1.1.0
orca plugin validate . --json
orca plugin dev load "$PWD" --json
```

Review the access request and use Orca’s exact approval command if you accept it. Check the result with `orca plugin list --json`. The remote plugin key should be `local.progress`. Keep the folder in place. Orca can run later changes to an approved development folder, so restrict write access and review updates before changing the checkout.

## On the viewing Mac

Open **Progress → All Macs** and check the host label. The viewing Mac can use a normal Git installation. The sharing Mac needs a development folder because Orca’s `plugin dev request` accepts only development workers.

A missing host or run can mean the remote worker is unavailable. Check pairing and the loaded folder before reopening the panel. File previews require the source file to remain accessible on the sharing Mac.

For two-way sharing, follow the sharing instructions on each Mac. Avoid running multiple copies on one host. To stop sharing through this worker, use `orca plugin dev unload local.progress --json` on the sharing Mac.
