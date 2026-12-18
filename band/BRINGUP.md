# Bringing up a band

How to check an assembled board for the first time, before the firmware exists, how to make it wearable without a
case, how to send its readings to OpenX with a test sketch, and a log of every band. The check numbers are the ones in
[FIRMWARE.md](FIRMWARE.md#bring-up-checks-each-band-before-casing). Cut the board out first
([ORDERING.md](ORDERING.md#9-when-the-boards-arrive)).

Do one board all the way through before starting the next.

**You need:** a multimeter with a continuity beep, a USB-C cable that carries data, a 100 kΩ resistor (1% if
you can), tape, a cell with its plug contacts already swapped ([README.md](README.md#power)), a finger lead,
and the Arduino IDE. A different resistor works if you change `TEST_OHMS` in the sketch; 47 kΩ to 220 kΩ is
fine.

**Finding things.** Turn the board so the USB and jack edge is at the top. Every name below is printed on
the board, except the XIAO's holes and the small feet.

- **Top side, XIAO on the left.** The XIAO's right-hand row of holes starts at the top with 5V, GND, 3V3.
  - **J1:** its two small feet face the XIAO. The one nearer the bottom edge is plus.
  - **SW1:** on the bottom edge, with its lever over the edge. Its three feet face the middle of the board: 1, 2
    and 3 from the left, with the wide gap (3 mm) between 1 and 2. Foot 1 joins J1's plus. Foot 3 and the four
    corner tabs join nothing. On is left, toward the XIAO end (metered on B01).
  - **J2**, counting down from its mouth at the top edge. Left row, beside the XIAO: 2, then 6 and 5 close
    together, at 0.9, 7.9 and 9.9 mm from the edge. Right row: 1, 3, 4, at 1.1, 4.0 and 9.9 mm. Feet 1 and 2 are
    joined. Foot 5 joins the XIAO's D8 hole, and foot 6 is GND.
- **Skin side, XIAO on the right.** TP2 and TP3 are against the top edge, 17 and 18 mm from the XIAO end, and
  TP1 is at 23.5 mm. TP5 and TP4 are behind the XIAO. The USB socket's shell is ground.

## Sand the edges

Each board has six rough patches, 3 to 4 mm long, where its panel tabs were. All the rough material is outside
the board's edge, so you only remove what sticks out. **Never go past the edge:** the copper starts 0.26 mm
inside it.

With the USB and jack edge at the top, and the XIAO on the left:

| Where | Patches, measured along the edge | Care |
|---|---|---|
| Left end | Two, 23.5–27.5 and 31.5–35.5 mm down from the top corner | None: nothing within 2.5 mm |
| One long edge: the top on one board of each panel, the bottom on the other | Two, 30–34 and 57.5–61 mm from the XIAO end | On the top edge, the jack sticks out beside the first. Don't press on the thin bar between the strap slot and the edge |
| Right end | Two, 5–8 mm from each corner | The strip behind them is held by a 4 mm neck and two 1.5 mm bridges |

**You need:** a dust mask (N95 or FFP2), eye protection, a flat stick about 4 mm wide, 220 and 400 grit paper to
glue to it (or a nail file), a strip cut from an old plastic card, the board's anti-static bag, a soft dry brush,
a sheet of paper, and a ruler.

1. Cell out, USB out. Photograph both sides and each patch.
2. Practise one patch on a bare board.
3. Lay the paper down. Put on the mask and eye protection: the dust is glass fibre. Touch something metal and
   earthed.
4. Slide the board into its bag with only the edge you're working on showing. No tape on U5, and no water or
   alcohol anywhere near it.
5. If a patch sticks out more than about 0.5 mm, nip it with flush cutters first, flat side to the board. Leave a
   little.
6. Hold the stick square to the board and flat on the edge. Stroke **along** the edge, not up and down across it.
   Light pressure, 220 grit.
7. Every few strokes, lay the ruler along the edge. Stop when it no longer rocks and a fingernail doesn't catch.
   If you see a bright metal line, you have gone too far: stop.
8. Do the left end first, then the long edge.
9. Do the right end last. Slide the plastic card into the slot behind the patch, without forcing it. Pinch the
   strip between finger and thumb right beside the patch, and keep to the lightest strokes. Never press in the
   middle of that end: C14 is 0.6 mm from the edge.
10. With 400 grit, take the sharpness off both corners of each patch: two or three light strokes.
11. Tip the board edge-down and brush the dust away from U5, the jack, the switch and J1. No canned air.
12. Pick up the dust with a damp paper towel, on the bench only. Wash your hands.
13. Look closely, with a phone's macro lens: the neck and bridges, U7 and C14, and the jack's mouth for grit.

## 1. With no power: cell out, USB out

Look along all four edges first. The layers should be one solid line, corners included. If one is lifting, stop: don't
power it, press on it or peel it.

Touch the probes together first. The meter should beep, and on ohms read under 1. If it doesn't, check the dial and the
leads, and change its battery.

Red on the first point, black on GND (on J1, black on the foot that isn't plus). A chirp that stops is a capacitor
charging. Only a steady beep counts, and a short beeps with the probes either way round. Elsewhere the probes' order
doesn't matter.

| Meter | Between | Should | Otherwise |
|---|---|---|---|
| Continuity | 3V3 and GND | Not beep | **Stop: a short** |
| Continuity | 5V and GND | Not beep | **Stop: a short** |
| Continuity | Each of the XIAO's other edge pads and the USB shell, nothing plugged into J2 | Not beep | **Stop: a short.** D1 is U6's interrupt, and D4 and D5 are the I2C lines |
| Continuity | SW1's feet 1 and 2 | Beep in one lever position. That one is on: mark it | Never: the switch isn't soldered. Both: a solder bridge, so no cell until it's fixed |
| Continuity | J1's two small feet, switch on, then off | Not beep | **Stop: a short** |
| Continuity | J2 feet 5 and 6, nothing plugged in | Not beep | Foot 5 is shorted to ground |
| Continuity | J2 feet 5 and 6, finger lead plugged in | Beep | A foot isn't soldered, or the plug isn't all the way in |
| Continuity | Each of the lead's snaps and J2 feet 4, 3 and 1 | One snap beeps on each | The jack differs from the design |

J2's feet, top side, with the USB and jack edge at the top:

```
   ← XIAO                                     strap slots →

                       plug goes in
                         ┌───────┐
  ═══════════════════════╡ mouth ╞════════════════════  top edge
      sleeve   foot 2  ▪┌┴───────┴┐▪  foot 1   sleeve
                        │         │
                        │         │▪  foot 3   ring
                        │   J2    │
         GND   foot 6  ▪│         │
      detect   foot 5  ▪│         │▪  foot 4   tip
                        └─────────┘
```

Foot 6 sits beside the XIAO's 3V3 pad, and foot 5 beside its D10 pad. Don't mix them up with the XIAO's own pads.

The snap that beeps on foot 4 is **tip**, on foot 3 **ring**, and on foot 1 **sleeve**. Label them. The band
uses tip and ring. On our SparkFun lead, red is tip, blue is ring and black is sleeve.

**A known fault in these boards.** J2's switch closes when a lead goes in (metered on B01, 2026-11-24, and the
maker's drawing agrees). The circuit was designed for one that opens. So the wrist contacts are connected only while a
lead is plugged in, and the lead never is. [Section 4](#4-fix-the-finger-lead-jack) is the fix. Until it's done:

- Everything but the lead can still be checked, with the lead unplugged.
- Skip the resistor across the lead's snaps.
- Never load code that drives D8 high: a plugged-in lead ties D8 to ground.

## 2. First power: USB only, no cell, SW1 off

Plug in the USB cable. If anything gets hot, or a reading is far out, unplug it. With no cell, the XIAO's red
light comes on and goes off after 30 seconds
([Seeed](https://wiki.seeedstudio.com/xiao_esp32c6_getting_started/)).

| Black probe on GND, red on | Volts |
|---|---|
| 3V3 | 3.3 |
| TP2 | 1.50 |
| TP3 | 1.00 |
| TP1 | 1.50 |

TP2 and TP3 may read about 1% low, because the meter loads them. They are 1.2 mm apart: don't bridge them.

Then load [bringup/bringup.ino](bringup/bringup.ino). Its first lines say how. If no port appears, hold the
XIAO's BOOT button while you plug the cable in. Open the Serial Monitor and send `r`.

With no cell in, judge only line 2, line 3, the temperature and the motion sensor. On line 2, `36` is the
battery gauge and may be short. The other lines need the cell and will say FAIL, and the whole run can take a
minute.

## 3. On the cell

1. Unplug USB, and put SW1 off. Meter the cell's plug one more time: plus must be in the triangle cavity.
   Write down its voltage, then plug it into J1. Meter J1's two small feet before you switch on: the foot nearer the
   bottom edge must be plus.
2. Switch on. The LED lights for 2 s, then blinks about once a second, while the sketch looks at the wrist contacts and
   the lead in turn. That is check 1. Leave it 10 s.
3. Tape the resistor across E1 and E2 (skin side, halfway down, 36 and 56 mm from the XIAO end). Keep its body and the
   tape off U5 between them, and your fingers off it. The LED goes solid. Leave it 10 s. A fast blink means it reads
   something, but more than 5% off.
4. Skip this until J2 is fixed. Plug in the lead, and tape the resistor's legs into its tip and ring snaps. Keep your
   fingers off here too: skin across the snaps adds to the reading. The LED goes solid again. Leave it 10 s.
5. Plug in USB without switching off first: switching on again on the cell clears the saved readings. The LED goes back
   to blinking. Send `r`, and keep the whole output. Judge the charge rate after 30 minutes on USB, not before. It
   reads low at first, or even far below zero: B02 showed -0.6 %/h and B04 -29.3 just after plugging in, and B01 6.9,
   then 23.9 after 30 minutes, where 120 mA into 500 mAh is 24. Until J2 is fixed, line 4 says FAIL because of the lead:
   judge its wrist reading.
6. Take the resistor off. Send `p` and open the Serial Plotter. Rest a fingertip on the pulse sensor, clear of E1 and
   E2. That is check 6.
7. With an insulated jumper wire, hold TP4 to the USB shell. With another, touch TP5 to the shell and let go. The LED
   stays off and the sketch stops answering. That is check 7. Take both wires away, then touch TP5 to the shell again
   to go back. TP5 and TP4 are 8.6 mm from the XIAO end, 4.4 and 9.5 mm below the USB edge. With one wire, do it in two
   halves: hold the XIAO's BOOT button and touch TP5, then hold TP4 and press the XIAO's RESET button.

The resistor only reads on the cell: the band disconnects its electrodes whenever USB is plugged in. Never
wear a band while it's plugged in.

## 4. Fix the finger-lead jack

*Done on five boards: B01 and B02 on 2026-11-25, and B04 to B06 on 2026-11-30. On B01, B04 and B05 every meter check
below passed. The leads of all five then read a nominal 100 kΩ resistor as 9.97 to 10.07 µS.* Do it last, once
everything else passes. One cut takes the jack's switch off D8. After that D8 alone picks the electrodes: released is the
lead, and held low is the wrist. Nothing senses the plug.

**You need:** a new pointed blade (a razor blade did B01), a phone macro lens or magnifier, tape, a soft dry brush, eye
protection and a dust mask.

**Where.** Top side, USB and jack edge at the top, XIAO on the left:

```
   XIAO's edge pads      gap          J2
   ┌────────┐                     ┌────────
   │  3V3   │      ▪ foot 6       │
   ├────────┤                     │
   │  D10   │      ▪ foot 5       │
   │        │      │              │
   └────────┘      ╪  cut here    └────────
                   │
                  ╱
                 ●  small round via
```

The trace is 0.2 mm wide, 20.2 mm from the XIAO end. It leaves the bottom of foot 5's pad 10.5 mm below the edge, runs
straight down for 0.8 mm, then slants left to the via. Cut only the straight part, about 10.9 mm down. D10's pad is
0.84 mm to the left, and the jack's body 0.8 mm to the right. The bare boards have the same trace: cut two of those
first.

1. Cell, USB and lead out, SW1 off. Tape the board down, with nothing pressing on U5. Photograph the spot.
2. Meter the "before" column below. D8 and foot 5 beeping confirms the trace.
3. Lay a strip of tape along the XIAO's pads, and another just right of the trace (not tried yet). On B01 about ten
   strokes, up to 2 mm long, ran onto the ground copper on the right and up to D10's pad on the left.
4. Hold the knife nearly upright. Make three to five light strokes across the trace, toward the jack, each under 1 mm.
   Stop when the bright line is broken. There are more layers below, so don't dig, and stay clear of the via.
5. Make a second cut 0.3 mm below the first. Flick out the sliver between them.
6. Brush the whole top side with the dry brush. Look between the XIAO's pads, where a slipped probe can leave shavings.
   No liquid and no canned air near U5. Photograph the spot again, framed the same way, and compare.
7. Meter the "after" column.

| Lead | Continuity between | Before | After |
|---|---|---|---|
| Out | D8 and foot 5 | Beep | **Silent** |
| In | D8 and foot 5 | Beep | **Silent** |
| Out | D8 and the USB shell | Silent | Silent |
| In | D8 and the USB shell | Beep | **Silent** |
| Out | Foot 5 and the USB shell | Silent | Silent |
| In | Foot 5 and the USB shell | Beep | Beep |
| Out | D10 and foot 5 | Silent | Silent |
| Out | D10 and D8 | Silent | Silent |
| Out | 3V3 and the USB shell | Silent | Silent |
| Out | 5V and the USB shell | Silent | Silent |

A bare board has no jack or USB shell. There, D8 and foot 5 beep before and are silent after, and D8 and GND, foot 5 and
GND, and D10 and foot 5 are always silent.

- **D8 and foot 5 still beep:** some copper is left. Give it one or two more light strokes.
- **D8 and the USB shell beep, and D8 and foot 5 don't:** a burr touches ground. Clear it.
- **D10, 3V3 or 5V beeps:** stop, and don't power it.

**Leave the cut bare.** It carries 3.3 V through 100 kΩ, beside pads that are bare already. If sweat bridges it, the band
reads the wrist while a lead is in, and nothing is damaged. Paint nothing on it: U5 is unsealed, and a liquid could creep
into the jack. If you want it covered before someone wears the band, a 4 mm square of polyimide (Kapton) tape fits below
foot 5, running right and down over bare board.

Then run section 3's steps 2 to 5 again, step 4 included: line 4 should pass. To undo the cut, bridge it with solder.

## 5. Make it wearable

*All ten steps done on B01, B02 and B04 to B06 by 2026-12-02.* Once a band passes all seven checks, tape its skin side,
stick its cell on and thread its strap. The board's gold finish is over nickel, so no bare pad may touch skin. Take one
band all the way through before sticking a cell on any other: the VHB tape bonds for good. Never wear a band while USB
is plugged in.

**You need:** the Kapton tape, the VHB tape, the strap roll, scissors, a new blade, a fine permanent marker,
and a piece of closed-cell foam a few millimetres thick for the temperature tab.

1. Cell unplugged, USB out, SW1 off. Brush the skin side clean and dry, and keep your fingers off it: skin oil stops
   tape sticking. No liquid near U5.
2. **Tape the skin side.** Cover it with Kapton everywhere except U5, overlapping each strip by about 1 mm: E1 and E2
   (on these bands the finger lead is the only site), TC1 on the tab, the test points and every part. Bring the strips
   up to U5's edges rather than cutting a hole over it: a blade can scratch its cover glass, and tape over the glass
   dims its light. Trim the tape back from both strap slots, the long ones by the edges. Tape straight over the two
   narrow slots by the tab: they're there only to keep the board's heat off U7, Kapton carries almost no heat across
   them, and covered they keep sweat from wicking through to U7. Press gently there, because the tab hangs on a 4 mm
   neck. When you're done, no bare gold faces the skin.
3. **Check it.** USB in, then send `r`: lines 2 and 3 pass as before. Rest a fingertip on the tape over TC1, nowhere
   else, and keep it there while you send `r` again: the temperature should read a few degrees higher than the first
   time. Unplug USB.
4. **Cover the jack's cut** with a 4 mm square of Kapton below foot 5 (section 4). With the wrist contacts taped over,
   sweat across the cut would switch a band with its lead in to them, and it would read nothing.
5. **Stick the cell on.** It goes on the top side over the sensor section, beside the XIAO, never on it. The VHB tape
   grabs at first touch, so fit the cell dry first. Leave it unplugged.
   - **Which way up.** Its lead leaves one corner of the taped end that holds its protection board. Point that end
     toward J1, and turn the cell over if need be, so the lead leaves from the corner nearest J1.
   - **Where.** Square to the board's edges, centred across it with about 3.5 mm to each strap slot, and with its far
     end about 2 mm short of the narrow slots by the tab. That puts its lead end about 30 mm from the XIAO end. Tick
     the board with the marker just outside two opposite corners.
   - **Tape it.** Wipe the spot and the cell's underside with a tissue just damp with isopropyl alcohol, or a dry one,
     and keep your fingers off both after that. Stick a 20 mm strip of the VHB tape along the middle of the underside,
     clear of its edges and short of the taped end.
   - **Stick it.** Lower it straight down onto the ticks, with none of the lead under it. Hold the board in your hand,
     not on the bench, where it would rest on U5: thumb on the cell's flat body, two fingers under the board either
     side of U5. Squeeze firmly for 30 seconds. Never use a tool, and never dent or bend the cell. The bond reaches
     about half its strength in 20 minutes and 90% in a day.
6. **Plug it in.** Meter the plug again: plus must be in the triangle cavity. With SW1 off, plug it into J1, and tape
   the plug down with Kapton. Tape, not RTV, keeps the cell removable, and there are no spares. Fold the spare lead
   into a flat S, with gentle bends, in the gap between the cell's end and the XIAO, and tape it down too. Keep it off
   D5 and out of the darker rectangle beyond the XIAO's antenna end, opposite its USB socket: the antenna needs that
   board clear of metal.
7. **Switch on.** The LED lights for 2 s, then blinks. Switch off.
8. **Cover the tab.** Foam over U7 keeps the room's air off the temperature sensor. Closed-cell polyethylene packing
   foam, white or pink, does; black foam conducts, so never use it. The VHB tape won't do: at 0.64 mm it's too thin to
   insulate. The tab hangs on a 4 mm neck, so press gently, with a fingertip under it.
   - **Cut the foam.** About 4 × 10 mm, the tab's depth by 10 mm across, and 3 to 5 mm thick: stack two or three
     pieces if it's thin.
   - **Cover U7.** Put a Kapton square about 5 mm across over U7 and C14, centred on U7, and trim any overhang at the
     board's end. It keeps the foam off their pins.
   - **Strap it down.** Lay the foam on the square, then a strip of Kapton about 30 × 5 mm along the tab over it, flush
     with the board's end, and press the strip's ends onto the tab either side. Tape grips polyethylene poorly, so the
     strip does the holding. Slice a wider roll lengthwise with the blade. The strip may lap over the narrow slots, but
     not onto the cell.
   - **Check it.** USB in, then send `r`: the temperature still reads. Unplug USB.
9. **Thread the strap.** Cut about 30 cm. Pass one end up through a slot from the skin side, over the cell, and down
   through the other slot. Keep the cell's lead out from under it. On the wrist, wrap both ends round and press them
   together.
10. **Label it.** Write the band ID with the fine marker on a small square of Kapton. Stick it on the top side, at one
    end of the darker rectangle beyond the XIAO's antenna end, not on the XIAO itself. Kapton is fine there: it's a
    thin plastic film, and radio passes through it. Metal would block it, so no foil tape and no silver or gold paint
    pen. Keep the label inside the rectangle, clear of SW1 and D5. The other end is for the setup network's password,
    which goes on with the firmware.

Then write the date in the log's **Wearable** column.

## 6. Send to OpenX

Before the first night, one band sends its readings to game night's OpenX workspace from a test sketch,
[telemetrytest/telemetrytest.ino](telemetrytest/telemetrytest.ino). It isn't the firmware: it has no setup hotspot and no
recording control, and it sends from switch-on to switch-off. B01 goes first. A second band is loaded the same way, as
the spare. Never wear a band while USB is plugged in.

**You need:** a band made wearable (section 5), its finger lead and fresh electrodes, the Arduino IDE as for the
bring-up sketch (section 2), the band's **Device ConnStr (primary)** from its Data Connection in the workspace
(`band-B01` for B01; see [openx/README.md](../openx/README.md)), and a 2.4 GHz Wi-Fi network.

1. **Start the cluster** in OpenX: **Cloud → Data → Data Fabric → Start Cluster**. It takes a while, and it bills while it
   runs, so stop it after the test.
2. **Upload the sketch.** USB in and SW1 on. Open `telemetrytest/telemetrytest.ino` and upload it as its first lines
   say: the same board as the bring-up sketch. Open the Serial Monitor at 115200 baud with **Newline**. Every 10 s it
   asks to be set up.
3. **Load its settings.**
   - Send `band B01`.
   - Send `wifi` and the network's name, then the network's password on the next line.
   - Copy the band's Device ConnStr (primary), and send `conn ` followed by all of it. Then copy something else, so the
     clipboard lets go of it.
   - Send `show`. The device's last 4 characters must match the end of this band's DeviceId: another band's string
     would send its readings under the wrong name.

   The band never prints the password, the string or its key. ⛔ Never take a screenshot while a connection string is in
   the Serial Monitor's input box.
4. **Watch it connect.** The Serial Monitor shows the Wi-Fi joined with its signal, the clock set, the hub connected, and
   then a status sent every 15 s. The LED blinks once every 3 s. On USB the band sends only its status.
   - "The hub refused the connection (code 5)": the string is another band's, or was cut short. Send `conn` again.
   - "Can't reach the hub yet" over and over: the network may block port 8883.
5. **See it in OpenX.** In the `recent` warm query's **Manage Query**, replace the text with the first query below and
   click **Run Query**. Don't commit: put the old text back afterwards. B01's `status` rows show, one every 15 s.
6. **Wear it.** Unplug USB and leave SW1 on. First leave it on the desk for 2 minutes and run the second query: all four
   streams should show, `PPG:GRN` included. Then put on the finger lead with fresh electrodes, and the band on the wrist
   you don't use for the mouse. Once it's connected, the LED blinks twice every 3 s: it's sending its readings, a message
   about once a second.
7. **Check the readings** after 10 minutes, with the second query:
   - `EDA:LEAD` reads through the lead, in µS.
   - `THERM` climbs as the band warms on the wrist.
   - `PPG:GRN` moves with the pulse.
   - `ACC:ACT` rises when the arm moves.
   - The `status` rows carry the battery (`bat`) and the Wi-Fi signal (`rssi`).
8. **Leave it running.** Past an hour it renews its token by reconnecting: the third query's `hellos` goes up by one,
   and `lost` stays at or near 0. Then switch the Wi-Fi network off for a minute and on again: the LED blinks fast,
   then twice again, and the rows come back.
9. **The rundown.** Charge it full on USB first, until the XIAO's charge LED goes out. Unplugged, let it run until the
   battery is low. At 15% it sends a `low_battery` event and blinks three times. At 5% or 3.50 V it sends a last
   `low_battery` and goes dark. The hours from the first row after unplugging to the last `low_battery` are the band's
   rundown. The cluster can be stopped while it runs: messages wait at the hub, with their times. To start the band again,
   switch it off, charge it, and switch it on.
10. **Switch it off** after the test: the hub counts every message. Stop the cluster.

The second band, the spare, goes through steps 2 to 5 with its own Device ConnStr, never B01's.

| LED | Meaning |
|---|---|
| Solid for 2 s | Starting |
| Fast blink | Not connected yet: no settings, no Wi-Fi, or no hub |
| One blink every 3 s | Connected on USB, sending its status only |
| Two blinks every 3 s | Connected on the cell, sending its readings |
| Three blinks every 3 s | The battery is low |
| Off | Switched off, or asleep after the battery ran out |

The queries, for B01. Change the band ID for another band. The first lists the latest rows, the second sums up the last
10 minutes of readings (with each stream's lowest and highest value), the third counts each run's messages, gaps, reconnects and hours, and the fourth lists the
events. The hub adds its own fields to every message, the device's ID among them, so the first and fourth leave
those out: a screenshot of their rows never shows the ID.

```
Devices | where EnqueuedTime > ago(15m) and RawData.band == "B01" | project EnqueuedTime, type = tostring(RawData.type), msg = bag_remove_keys(RawData, dynamic(["iothub-connection-device-id", "iothub-enqueuedtime"])) | order by EnqueuedTime desc | take 20
Devices | where EnqueuedTime > ago(10m) and RawData.band == "B01" and RawData.type == "data" | mv-expand d = RawData.d | extend s = tostring(d.s), seq = tolong(RawData.seq), dt = todouble(d.dt), one_msg = d.v | mv-expand v = d.v to typeof(real) | summarize msgs = count_distinct(seq), samples = count(), lowest = min(v), highest = max(v), mean_dt_us = avg(dt), (latest_seq, latest) = arg_max(seq, one_msg) by s
Devices | where RawData.band == "B01" | summarize first_at = min(EnqueuedTime), last_at = max(EnqueuedTime), msgs = count_distinct(tolong(RawData.seq)), lo = min(tolong(RawData.seq)), hi = max(tolong(RawData.seq)), hellos = countif(RawData.kind == "hello") by boot = tolong(RawData.boot) | extend lost = hi - lo + 1 - msgs, hours = (last_at - first_at) / 1h
Devices | where RawData.band == "B01" and RawData.type == "event" | project EnqueuedTime, event = tostring(RawData.kind), msg = bag_remove_keys(RawData, dynamic(["iothub-connection-device-id", "iothub-enqueuedtime"])) | order by EnqueuedTime asc
```

Then fill in the log's **Sending to OpenX** table.

## Log

Band IDs only, never who wears which. "—" means not done yet.

| Band | Cell, resting | 3V3 | TP2 | TP3 | TP1 | Jack | 1 | 2 | 3 | 4 wrist | 4 lead | 5 | 6 | 7 | Wearable |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| B01 | 3.97 (gauge) | 3.3 | 1.50 | 1.00 | 1.50 | Switch reversed; tip, ring, sleeve as designed; trace cut 2026-11-25 | pass | pass | pass | 10.02 µS | 9.97 µS | pass, 23.9 %/h | pass | pass | 2026-12-02 |
| B02 | 3.96 (gauge) | normal | normal | normal | normal | Switch reversed; tip, ring, sleeve as designed; trace cut 2026-11-25 | pass | pass | pass | 9.97 µS | 9.98 µS | pass, 1.7 %/h | pass | pass | 2026-12-02 |
| B03 | Not powered: 3V3 and D1 beep to ground, and the corner by U6 is lifting (2026-11-25) | — | — | — | — | — | — | — | — | — | — | — | — | — | — |
| B04 | 3.94 (meter) | 3.29 | 1.47 | 0.96 | 1.49 | Switch reversed; tip, ring, sleeve as designed; trace cut 2026-11-30 | pass | pass | pass | 9.97 µS | 9.98 µS | pass, 2.9 %/h | pass | pass | 2026-12-02 |
| B05 | 4.01 (meter) | 3.26 | 1.47 | 0.98 | 1.48 | Switch reversed; tip, ring, sleeve as designed; trace cut 2026-11-30 | pass | pass | pass | 9.98 µS | 10.07 µS | pass, 16.4 %/h | pass | pass | 2026-12-02 |
| B06 | 3.94 (meter) | 3.28 | 1.49 | 0.97 | 1.48 | Switch reversed; tip, ring, sleeve as designed; trace cut 2026-11-30 | pass | pass | pass | 9.98 µS | 9.98 µS | pass, 28.5 %/h | pass | pass | 2026-12-02 |

**Sending to OpenX** (section 6). Band IDs only.

| Band | Date | Status on USB | 10 minutes worn | Past an hour | After a Wi-Fi drop | Rundown | Notes |
|---|---|---|---|---|---|---|---|
| B01 | 2026-12-09 | pass: a `status` every 15 s; 81.4%, -44 dBm | pass, 2026-12-17: all four streams, the pulse after a fix | pass, 2026-12-17: 3 token renewals in 2.5 h, nothing lost | pass, 2026-12-17: back as soon as the Wi-Fi was, after 4 min; the last 30 s or so kept, 231 messages lost | pass, 2026-12-17: 5.18 h to the last `low_battery` (5%, 3.600 V), the first (15%) after 4.69 h, and no messages lost but the Wi-Fi drop's. The gauge read 97% when it was unplugged but the cell only 3.97 V, so a full charge should last at least as long | Switched off and on once mid-run, for about 9 s; the rundown spans both |
