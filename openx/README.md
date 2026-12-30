# OpenX: the game-night workspace

Game night's telemetry lives in its own [OpenX](https://openx.fathym.com) workspace:
- the bands, the Impostor plugin and the voice bot send to IoT Hub
- OpenX stores everything in Azure Data Explorer (ADX)
- voice audio goes to the workspace's file storage
- the workbench runs beside it

This is the one-time setup, for the host. The architecture is in the [root README](../README.md).

The plugin and the voice bot read the credentials from Steps 5, 7 and 8 from the home lab's `.env`
([server/README.md](../server/README.md), Step 7b), and the workbench reads a night through Step 6's
saved queries ([workbench/README.md](../workbench/README.md)). Keep every credential in a password
manager too.

UI labels and behaviour below were checked against OpenX's source on 2026-10-22, and Steps 1 to 8
against OpenX itself in a run finished on 2026-12-07. Where OpenX's own docs disagree, this follows
the code.

## Before you start

- **An OpenX plan with private infrastructure** (Pro or Sovereign), plus the right to deploy. Without
  it, Cloud Connections shows "Upgrade needed".
- **An Azure subscription you own.**
  - OpenX creates an app registration and gives it Owner on the subscription, so connecting needs an
    Azure sign-in that can register apps (Graph Application.ReadWrite.All).
  - It also needs Owner or User Access Administrator on the subscription. A directory admin can
    approve once if you can't.
- **Costs.**
  - IoT Hub S1, about $25 a month.
  - An ADX Dev cluster, billed while it runs: stop it between game nights (see
    [Between game nights](#between-game-nights)).
  - A small storage account, Key Vault and Log Analytics.

**Order matters:** cloud, then landing zone, then IoT, then Data Connections. A Data Connection
created before the private IoT exists lands on Fathym's shared hub. When it moves to your hub, it
becomes a new device with new keys, and every band would need re-provisioning.

## Step 1: Create the workspace

1. **Workspace → View All... → + Create New Workspace.** Name it `game-night` and click **Create**.
   OpenX switches you into it.
2. **Keep the team to the hosts.** Everyone on the workspace's team can read all of its telemetry,
   every player's biometrics included. Invite only people who may (Workspace → **Team Members**).
   Players never join it: the Impostor plugin, the voice bot and each band send with credentials of
   their own (Step 5).

   After inviting, reopen the dialog to confirm the person is listed: the "Invitation sent" toast
   shows even when the server refuses.

## Step 2: Connect your Azure subscription

1. **Cloud → Foundation → Cloud Connections → Bring Your Own Cloud → Sign in with Microsoft.**
2. Choose the directory, then **Select Subscription**, pick yours and click **Connect Subscription**.
3. If it asks, use **Approve access in Azure**, then Connect again.

OpenX creates an app registration named `eac|<workspace ID>|Workspace`, with Owner on the subscription.
The middle is the workspace's ID, not its name.
A workspace holds one cloud.

## Step 3: Provision the landing zone

**Cloud → Foundation → Landing Zone.**
- Pick a **Region** near you and your players. It's permanent, and Step 4 uses it too.
- Click **Provision Landing Zone**.

This creates a resource group (`ftm-lz-…`) with a storage account, Key Vault, Log Analytics and
Application Insights. The storage account is where voice audio will live.

## Step 4: Provision IoT

**Cloud → Data → Data Fabric** (it appears once the landing zone exists):

| Field | Set to | Why |
|---|---|---|
| Data Fabric resource group | The name it fills in | It can't change later |
| Data arrival | **Live** | Queryable in about 20 s. Bulk batches every 5 minutes. |
| Keep telemetry for | 90 days, or 30 | ADX's retention. Pick what the group agreed for biometrics. |
| Cluster tier | Dev (no SLA) | One node, lowest cost |
| Hub tier / units | S1 / 1 | One S1 unit takes 400,000 messages a day; a 4-hour night with 8 bands is about 115,000. Device twins need S1, not Basic. |
| Cold path | Off | It bills and can't be turned off later |
| Cluster auto-stop | On | Azure stops the cluster after 5 days with no data and no queries, in case you forget to |

Click **Save & Provision**. The ADX cluster takes 10–20 minutes. Device provisioning (DPS) and
Edge modules show as disabled: OpenX hasn't built them yet.

This creates, in a `…-data-fabric` resource group:
- the IoT Hub
- an ADX cluster with the database `telemetry-<hash>` and the table
  `Devices(DeviceID, EnqueuedTime, MessageID, RawData)`
- the hub-to-ADX connection

**Gate:** the window says the analytics cluster is running, and offers **Stop Cluster**. If the first
save stalls, save once more. OpenX's QA saw this, and a quota refusal shows as "Creating" for 30
minutes instead of failing.

## Step 5: Create the Data Connections

One Connection per sender. Each is one IoT Hub device:

| Connection ID | Sender | Its credential goes to |
|---|---|---|
| `impostor` | Impostor plugin | `GAMENIGHT_IOT_CONNECTION` in the Impostor host's settings |
| `voice` | Voice bot (events) | `GAMENIGHT_IOT_CONNECTION` in the voice bot's settings |
| `band-B01` … `band-B08` | Each band | Loaded into the band over USB ([band/FIRMWARE.md](../band/FIRMWARE.md#provisioning)) |

1. On the canvas, drag **Connection** from the node bank (top left) for each row, and set its
   **Connection ID**.
2. Click **Commit Changes** (the save icon, top right), then **Deploy** in the top bar, and confirm in
   the Deploy dialog. Deploy registers the hub devices.
   - Wait until Step 4's cluster is running: a deploy while IoT is still provisioning fails with "no
     IoT Hub name was supplied".
3. **Copy each credential.** Select the Connection → Inspector → **Connection Info**.
   - **Device ConnStr (primary)** is what the plugin and the voice bot take.
   - For a band, the host loads the same string's `HostName`, `DeviceId` and `SharedAccessKey`.
   - Ignore the "Device SAS (… 7d)" tokens. They expire, and senders mint their own.
   - ⚠️ After selecting another Connection, check that the DeviceID changed before you copy. The
     Inspector can keep showing the previous Connection's info; click away and back, or reload.

**Device IDs are hashes:** SHA-256 of the workspace and the connection's internal ID, not the name you
typed. That's why every message names its own sender (`src`, and `band` for bands). Write down each
band's **DeviceID** from Connection Info: Step 7 needs them.

**Check the copies** before using them: in the Azure portal, open the hub's **Queries** and run
`SELECT deviceId, tags.DeviceName FROM devices`. OpenX tags each device with its Connection ID, so
each row pairs a DeviceID with its Connection.

**Gate:**
1. **Send test messages as `impostor` from a terminal.** API Manager's **Send POST** (APIs → API
   Manager → Device Connectivity) is refused by the browser, because IoT Hub sends no CORS headers.
   Copy `impostor`'s **Device ConnStr (primary)**, then from the repo's root, in PowerShell:

   ```powershell
   $env:GN_TEST_CONN = Get-Clipboard; deno run --allow-env=GN_TEST_CONN --allow-net openx/send-test.ts 10 3; Remove-Item Env:GN_TEST_CONN
   ```

   It sends ten messages three seconds apart, minting its own token as a sender does, and never
   prints the key. Each should answer 204. Copy something else afterwards, so the clipboard lets go
   of the string.
2. Then run `Devices | order by EnqueuedTime desc | take 10` as a warm query (Step 6). The test rows
   appear within about 20 s.
3. OpenX's Live Stream doesn't show a private hub's messages yet, and says so. Use the warm query to
   check arrivals.

## Step 6: Surface and warm queries

1. Drag **Surface** onto the canvas, name it `game-night`, and draw an edge from every Connection to
   it. Click **Commit Changes**.
2. **Manage Surface**, drag **Warm Query**, connect it, and set:
   - **Query Name** `recent`
   - **API Path** `recent`
3. **Manage Query**: enter `Devices | order by EnqueuedTime desc | take 100` and **Run Query**. Then
   Commit Changes.
4. **The workbench's two queries.** Add two more Warm Query nodes the same way, each connected to every
   Connection, with the Query Name and API Path below. The workbench calls them by those paths.

   **`sessions`**, the start and stop of every session:

   ```kusto
   Devices
   | where tostring(RawData.src) == "session"
   | project EnqueuedTime, RawData = bag_remove_keys(RawData, dynamic(["iothub-connection-device-id", "iothub-enqueuedtime"]))
   | order by EnqueuedTime desc
   | take 200
   ```

   **`window`**, everything that arrived in a stretch of time:
   - On its **Parameters** tab, **Add parameter** twice: `window_start` and `window_end`, each a
     `datetime` and **Required**.
   - On its **Steps** tab, for the query's step, **Declare value** `window_start` as a `datetime`, and
     set where it comes from to **Request parameter window_start**. Do the same for `window_end`.
   - Its query:

   ```kusto
   Devices
   | where EnqueuedTime >= window_start and EnqueuedTime < window_end
   | project EnqueuedTime, RawData = bag_remove_keys(RawData, dynamic(["iothub-connection-device-id", "iothub-enqueuedtime"]))
   | order by EnqueuedTime asc
   ```

   To try `window`, give both parameters a value on the Parameters tab, such as the last hour, and Run
   Query. Both queries leave out the two fields IoT Hub adds to every message, one of which is the
   device's ID, so no answer carries it.
5. **Commit Changes**, then **Deploy**. A warm query's address serves what was last deployed; until then
   it answers `WARM_QUERY_NOT_DEPLOYED`.

**Drafts over the API** (`POST https://openx.fathym.com/ox-api/warm-queries`, with the whole draft as
`WarmQuery`) answer at most 100 rows, which is why the workbench reads saved queries. A bare
`{"Query": …}` body is refused with `WARM_QUERY_BODY_LEGACY`, and so is a command that starts with a
dot.

## Step 7: Recording control (the hub's service policy)

OpenX can't message devices yet, so the voice bot sets each band's device twin directly
on your hub. The hub is in your subscription, so this works outside OpenX.

1. **Azure portal → resource group `…-data-fabric` → the IoT Hub → Shared access policies → `service`.** Copy
   its primary connection string into the voice bot's settings as `GAMENIGHT_IOTHUB_SERVICE`.
2. Put the DeviceIDs of every band from Step 5 in `GAMENIGHT_TWIN_DEVICES`, comma-separated.

**On `/gamenight start`**, the bot sets each one's desired properties to `recording: true` and a new
`session`. **On `/gamenight stop`**, it sets `recording: false`.

What OpenX owns and what's safe to touch:
- **Desired properties** survive OpenX deploys. OpenX patches only its own tags (`WorkspaceLookup`,
  `DeviceName`, `DataConnectionLookup`), and changes to those three are reverted.
- **`iothubowner`.** Don't delete or regenerate it. OpenX reads that policy's secondary key, and the
  hub-to-ADX connection is bound to it.
- **Consumer groups.** For your own tools, use the `service` policy and a consumer group of your own,
  never the `openindustrial…` groups.
- **Retiring a band** (lost, or leaving the group). Switch its Connection off in OpenX, or delete it.
  A device disabled only in the Azure portal is re-enabled at the next deploy.

## Step 8: API keys and file rights

**APIs → API Keys** mints a JWT:
- **Lifetime.** Up to 90 days. Pick 30 days or less, keep keys out of anything shared, and set a
  monthly reminder to re-mint.
- **Rights.** They start unticked. Tick only what the key needs, click **Generate JWT**, and copy the
  key straight away.
- **Revoke.** The list below the form shows each key's expiry, with a **Revoke** button.

| Key for | Rights | Goes to |
|---|---|---|
| Voice bot audio uploads | Upload files (`Workspace.Files.Write`) | `GAMENIGHT_OX_TOKEN` in the voice bot's settings |
| The workbench, reading nights on your own computer | Run saved queries (`Workspace.WarmQuery.Run`) and Read files (`Workspace.Files.Read`) | `FATHYM_OX_SERVICE_JWT` in the environment Claude Code starts from ([workbench/README.md](../workbench/README.md)) |

**If `Workspace.Files.Write` isn't offered,** your access card lacks it.
- As the workspace's sole owner, you can grant yourself a configuration that has it. Use
  **Cloud → Foundation → App Identity → Configurations** (enabled once App Identity is set up), then
  `POST /ox-api/access/members/<you>/cards` with `{"AccessConfigurationLookup": "…"}`.
- If that's unclear in the UI, ask the OpenX team. Voice audio can't be uploaded until it's done.

**File storage:**
- **Upload:** `POST /ox-api/files?name=voice/<session>/<file>.ogg` with the raw bytes and
  `Content-Type: audio/ogg`.
  - Up to 500 MB.
  - Never overwrites: an existing name returns 409.
- **List:** `GET /ox-api/files?prefix=voice/`, 100 a page by default. `limit` takes up to 1000, and each
  answer's `Cursor` asks for the next page while `HasMore` is true.
- **Download:** `GET /ox-api/files/content?name=…`.
- There's no file browser in the UI.

## Step 9: Host the workbench

The hosted copy serves only the synthetic demo night. Give it no OpenX key: real nights are read on the
hosts' own computers, through Claude Code ([workbench/README.md](../workbench/README.md)).

1. Inside the surface, drag **Workbench**. If it isn't in the node bank, ask the OpenX team.
2. **Source:**
   - **Repo** `ttrichar/game-night`. Public works.
   - **Ref:** a tag or commit SHA, to pin it. A branch redeploys its latest commit on every deploy.
   - **Entry** `workbench/game-night.ts`.
   - Leave **Dockerfile** empty. The default installs fai 0.0.785, the version the workbench pins.
3. **Modes:** **Add mode → MCP**. **Who may call this mode** is **Identity**, the default, or **None**.
   OpenX's docs say an Identity mode answers `403 WORKBENCH_LOGIN_NOT_REGISTERED` at OpenX's address
   until App Identity registers its app. None lets anyone with the address call it, which suits a copy
   that serves only the made-up night. Only someone with `Workspace.Access.Manage` can choose None.
4. **Hosting:** APISlug `game-night`. Min replicas 0 (scales to zero; the first call takes 5–15 s) or
   1.
5. **Environment:** leave out `FATHYM_OX_SERVICE_JWT` and `GAMENIGHT_OX_API`. Without both, the
   workbench serves the demo.
6. **Commit Changes → Deploy.** The MCP endpoint appears on the Hosting tab and under **APIs → API
   Manager → Workbench MCP**: `https://openx.fathym.com/ox-api/w/<workspace id>/workbenches/game-night/MCP`,
   with the workspace's ID from **Workspace → Settings**.

With a landing zone, the workbench deploys into your subscription. That needs a registry token on
Fathym's side; if the deploy refuses, ask the OpenX team.

## Between game nights

- **Stop the cluster.** In **Cloud → Data → Data Fabric**, use **Stop Cluster** after a night and **Start
  Cluster** before the next. The hub holds arriving telemetry for 7 days, so a band that sends while
  the cluster is stopped loses nothing within that window. Auto-stop (Step 4) stops a forgotten
  cluster after 5 idle days.
- **Re-mint keys** before they expire: the voice bot's, the workbench's, and your own.
- **Retention.** "Keep telemetry for" can be lengthened any time. Shortening it asks for confirmation
  and makes older data eligible for removal.

## Privacy and deletion

- **Where the data is.** Raw biometrics, game events and voice metadata live in the workspace's ADX
  database. Audio lives in the landing zone's storage account. Both are in your subscription.
- **Deleting audio.** `DELETE /ox-api/files?name=…&comment=…` is a soft delete, restorable for 90 days.
  It needs **Cloud → Data → Provenance** provisioned, for the audit trail. OpenX has no purge. To delete
  audio for good, as agreed once it's transcribed, delete the blobs in the storage account's `files`
  container, including `.oi-trash/`, in the Azure portal.
- **Deleting telemetry.** OpenX has no telemetry delete. Retention expires it. Removing data sooner is
  done in Azure: ADX admin commands on the `telemetry-…` database, or deleting the database or
  cluster.
