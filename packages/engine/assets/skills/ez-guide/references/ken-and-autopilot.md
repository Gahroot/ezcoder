# Nolan, helpers and extras

## Contents

- Who Nolan is
- Talking to Nolan with @Nolan
- Nolan's working line
- Nolan's model
- Autopilot
- Plan decisions
- Helper agents (critters)
- Radio
- Common questions

<<<<<<< HEAD:packages/engine/assets/skills/ez-guide/references/ken-and-autopilot.md
Nolan is EZ Coder's second agent in a Code window. EZ Coder does the building; Nolan is a mentor and reviewer who reads what EZ Coder has been doing and gives you a second opinion. This page also covers helper agents (critters), trophies, your level, the radio and celebrations.
=======
Nolan is EZ Coder's second agent in a Code window. EZ Coder does the building; Nolan is a mentor and reviewer who reads what EZ Coder has been doing and gives you a second opinion. This page also covers helper agents (critters) and the radio.
>>>>>>> snap-0155:packages/engine/assets/skills/gg-guide/references/ken-and-autopilot.md

## Who Nolan is

- Nolan is a separate, read-only agent that sits alongside EZ Coder in the same Code window. He can read EZ Coder's conversation, but EZ Coder never sees what you say to Nolan.
- Nolan doesn't edit your code. He answers questions, reviews work and reviews plans.
- Nolan is available in Code windows only. In Chat and Motion there is no Nolan. In a Goal window, EZ Goals asks its questions in the chat (see `references/chat-motion-goals.md`).
- Nolan's messages appear in the chat with his critter mark (a wizard) and the name Nolan on top, so you can tell them apart from EZ Coder's replies. The mark walks while he types.

## Talking to Nolan with @Nolan

- Start your message with `@Nolan` followed by your question, for example `@Nolan is this approach sound?`. Upper or lower case both work, and a colon after it is fine.
- The composer placeholder reads **Ask anything, @ to mention, / for commands**; `@Nolan` is one of the mentions.
- `@Nolan` only counts at the very start of the message. While it's there, typing `@` doesn't open the file picker.
- Your `@Nolan` message shows as a ringed bubble, and Nolan's reply streams in below it.
- Nolan can't take attachments. If you attach files to an `@Nolan` message you'll see "Nolan cannot receive attachments. Remove @Nolan to send them to EZ Coder."
- Nolan can answer while EZ Coder is in the middle of a run; the two work at the same time.
- An `@Nolan` message with nothing after it isn't sent.

## Nolan's working line

- While Nolan is answering, an activity bar shows **Nolan is thinking…** in Nolan's colour, with the elapsed time and his output token count.
- The red Stop button on the composer stops whichever of EZ Coder, Autopilot or Nolan is busy.
- During an Autopilot review the bar reads "Nolan reviewing…".

## Nolan's model

- Nolan uses EZ Coder's model by default. You can pin a different model for him in the **Model** panel: pick the Nolan target, then choose "Follow EZ Coder" or a specific model.
- The choice is saved per project.
- You can't change Nolan's model while EZ Coder, Nolan or an Autopilot review is running; the control dims until they finish.
- If Nolan or Autopilot hits a model error, the error notice offers a "Switch Nolan's model" picker.
- Paid fast modes are never used by Nolan. Details: `references/models-and-sign-in.md`.

## Autopilot

<<<<<<< HEAD:packages/engine/assets/skills/ez-guide/references/ken-and-autopilot.md
- Autopilot makes Nolan review EZ Coder's work automatically. Turn it on or off with the **Autopilot** switch in the **More** panel, the ⋯ key on the bottom bar. Its small switch shows on or off. Its tooltip says: **Autopilot: after each run, Nolan reviews the work and EZ Coder continues if it needs changes**.
=======
- Autopilot makes Nolan review EZ Coder's work automatically. Turn it on or off with the **Autopilot** switch in the **Tools** popover, the **Tools** key on the bottom bar. Its small switch shows on or off. Its tooltip says: **Autopilot: after each run, Nolan reviews the work and EZ Coder continues if it needs changes**.
>>>>>>> snap-0155:packages/engine/assets/skills/gg-guide/references/ken-and-autopilot.md
- The setting is saved per project and only exists in Code windows.
- You can't flip the switch while EZ Coder is running or Nolan is reviewing.
- Flipping it says so over the chat in big ASCII letters, "KEN IS ON" or "KEN IS OFF", which gather in, rest a moment and crumble away.

### What happens on each run

- After EZ Coder finishes a run, Nolan looks at what you asked for, what EZ Coder did and which files changed.
- If the work needs more, Nolan sends EZ Coder back in. His message in the chat starts with "Sending EZ Coder back in:" followed by what he asked EZ Coder to do. EZ Coder then runs again and Nolan reviews again.
- If the work is done, Nolan posts a short all-clear line.
- If he thinks you need to decide something, he says so (for example "Need you to weigh in on this one.") and stops.
- After 3 review rounds for one message, Autopilot pauses with "Paused autopilot after 3 rounds. Take a look before I keep going."
- Busywork such as commits or status checks isn't reviewed.
- Nolan checks for unfinished work and what you actually asked for; he doesn't chase optional polish.
- Failed or unfinished checks stay marked Unverified; Nolan won't paper over them.
- Pressing Stop also stops an Autopilot review in progress.
- In a Code window with Autopilot on, Nolan answers EZ Coder's question cards for you: the card shows **Nolan:** and his answer. When it's a call only you can make, the card says **Nolan left this one for you** with his reason.
- If a question is left to you and you don't answer within 2 minutes, EZ Coder carries on with its best guess (10 minutes without Autopilot). Your later answer still gets sent.

## Plan decisions

- When EZ Coder submits a plan and Autopilot is on, Nolan reviews the plan before you see it in Plan review.
- He looks for steps that don't need to be there, bad ordering, things split in the wrong place and unhandled cases. He doesn't nitpick taste.
- If he approves it, he posts "Plan looks solid. Approved it — implementation is underway." and EZ Coder starts building.
- If he has feedback, EZ Coder revises the plan in read-only mode, so no code changes before approval.
- If he hands the plan back to you, the accept controls appear as normal. Your decision always wins. Plan review itself is covered in `references/code-mode.md`.
- After a decision, a small critter line is left in the chat:
  - Accepted: for example "Plan accepted. The critters are building it".
  - Feedback: for example "Feedback sent. A critter is redrafting the plan".
  - Rejected: for example "Plan rejected. Nothing was built".

## Helper agents (critters)

- When EZ Coder splits work across helper agents (sub-agents), a lane of ASCII ground opens above the message box. Each helper beams in as a critter and paces along it. Point at one to see its tag: its name, the tokens it has used and what it's doing.
- Finished helpers crumble out, and the lane closes once the last one has gone.
- Critters are flat grey silhouettes. Each project and each helper gets its own critter shape.
- A line in the chat tracks the group, led by a critter silhouette that walks while they work, for example "Sent a critter off to help…" or "Launched 3 critters to dig in…".
- The line's wording shows the state. It is brighter and shimmers while they work, and turns quiet once they're back:
  - Still working: "One critter is still on the case…".
  - Finished: "The critters are back with the goods".
  - One or more failed: "The critter ran into trouble". The critter is faded.
  - You stopped them: "The critters were called back". That's not a failure.
- Small critters also lead rows in popovers such as Schedules. They mean the same everywhere: walking is busy, standing still is idle or done, a dimmed critter is waiting, and a faded one means something went wrong.
- Critters also appear on Home (your projects' critters pacing under the title), in the sidebar next to each project (walking while one of its sessions works), over the plan review box, and in error notices. They're decoration and don't need any action.

## Radio

- EZ Coder has a built-in internet radio with a list of stations.
- In a session window: open the **More** panel (the ⋯ key on the bottom bar) and choose **Radio**. Pick a station, then **Play** or **Pause**, and set the volume.
- If the app crashes or is force-quit, the next launch stops any leftover player.
- While music plays, the deck shows an **On air** key; click it to open the player.

## Common questions

Q: Who is Nolan?
A: Nolan is EZ Coder's second agent in Code windows, a read-only mentor and reviewer. He reads EZ Coder's conversation and gives you a second opinion, but never edits code.

Q: How do I ask Nolan something?
A: Start your message with `@Nolan`, for example `@Nolan does this plan make sense?`. His reply appears in the chat under his name.

Q: Does EZ Coder see what I say to Nolan?
A: No. Nolan can read EZ Coder's conversation, but your `@Nolan` messages and his replies aren't sent to EZ Coder.

Q: Why can't I attach a file to Nolan?
A: Nolan doesn't accept attachments. Remove `@Nolan` to send the files to EZ Coder instead.

Q: Can I use a different model for Nolan?
A: Yes. Open the **Model** panel, choose the Nolan target and pin a model, or pick "Follow EZ Coder" to match EZ Coder. It's saved per project.

Q: What does Autopilot do?
A: After each EZ Coder run, Nolan reviews the work. If something is missing he sends EZ Coder back in, up to 3 rounds per message, then reports or hands it back to you.

Q: How do I turn Autopilot on?
A: Open the **Tools** popover (the **Tools** key on the bottom bar) and click **Autopilot**. You'll see "KEN IS ON" over the chat. It's remembered for that project.

Q: Why did Autopilot stop after a few rounds?
A: It pauses after 3 review rounds for one message so it can't loop forever. Check the work, then send a new message to carry on.

Q: How do I stop Nolan or an Autopilot review?
A: Press the red Stop button on the composer. It stops whichever of EZ Coder, Autopilot or Nolan is working.

Q: Did Nolan approve my plan without asking me?
A: With Autopilot on, Nolan reviews plans and may approve them, saying "Plan looks solid. Approved it — implementation is underway." With Autopilot off, plans always wait for you in Plan review.

Q: What are the little critters above the chat?
A: They're EZ Coder's helper agents, one critter per helper, on a strip of ASCII ground above the message box. Point at one to see its name, tokens and what it's doing. They crumble out when they finish.

Q: How do I play music?
A: Open **Radio** from the **More** panel (the ⋯ key on the bottom bar) in a session, pick a station and press **Play**.

Q: How do I turn the radio off?
A: Click the **On air** key on the deck and press **Pause**.
