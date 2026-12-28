/**
 * Human-readable release notes shown in the dedicated "What's new" window.
 *
 * MAINTENANCE: this list is rewritten by the `/release` flow documented in
 * `.ezcoder/commands/release.md` (Track B). Keep entries newest-first and keep
 * every item focused on one user-visible improvement.
 */
export interface ChangelogEntry {
  /** App version this entry ships in, without a leading "v". */
  version: string;
  /** Release date, ISO `YYYY-MM-DD`. */
  date: string;
  /** One cohesive bullet per distinct feature; backticks highlight controls and names. */
  items: string[];
}

/** Newest first. Prepended by the `/release` flow. */
export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.150.0",
    date: "2026-12-28",
    items: [
      "`Play` is harder to sneak past. I taught it to read saved scripts and package scripts before a coder runs them, and a command that installs and then pushes now needs your yes for both.",
      "`TLDR` now sticks. It was slipping back into essays on long runs and sometimes answering twice, so I fixed both. You get the answer and what you need to do.",
      "`Plan mode` can finally look around properly, so safe lookups stop getting blocked. And when I ask you something mid-task, I now wait `30 minutes` for your answer instead of `5`.",
      "Follow the work without the clutter. Tool calls fold into one line that names what is happening right now. Click it when you want the details.",
      "Coming back to a chat feels right again. I fixed the tidying notice that never left, the unread dots that hung around, and long `Claude Code` runs that could wait forever.",
    ],
  },
  {
    version: "0.149.5",
    date: "2026-12-22",
    items: [
      "`Auto-approve` in Play asks you less. Cleaning up its own temp files no longer stops to check, a late `Yes` on an approval now counts, and every risky step in a command gets checked, not just the first.",
    ],
  },
  {
    version: "0.149.4",
    date: "2026-12-21",
    items: [
      "`Claude Opus 5.6` and `Claude Sonnet 5.6` are here. Pick them in the model menu right next to Opus 5.5 and Sonnet 5.5, turn the effort all the way up to max, and every chat remembers its own pick, even after a restart.",
      "Play can now run hands free, one project at a time. Turn on `Auto-approve` for a project, read exactly what it covers, and its coder pushes, installs and moves past plan review without stopping to ask. Payments, logins and deleting data still always ask you first.",
      "The activity bar now tells you what the agent is doing right now, in its own words, so you always know where a long run is at.",
      "If your answer to one of the agent's questions doesn't send, I keep it right where you left it so you can retry in one click instead of typing it all again.",
    ],
  },
  {
    version: "0.149.3",
    date: "2026-12-16",
    items: [
      "The Mac download (`.dmg`) is now notarized by Apple too, not just the app inside it, so opening it shows no warning on any Mac.",
    ],
  },
  {
    version: "0.149.2",
    date: "2026-12-16",
    items: [
      "EZ Coder for Mac is now signed with my Apple `Developer ID` and notarized by Apple. It opens with a normal double-click, even on locked-down work Macs, with no security warnings and no workarounds.",
    ],
  },
  {
    version: "0.149.1",
    date: "2026-12-13",
    items: [
      "I taught `Astra` to break long videos into shorter clips and keep the sound in sync. If it hits the read limit, you can keep chatting without running `/compact`.",
    ],
  },
  {
    version: "0.149.0",
    date: "2026-12-12",
    items: [
      "I gave `Astra 6.3` and `Astra 6.3 Fast` ears. Drop in a recording or a video, or just point me to a project folder. I can find the clip and check what you see and hear at the same moment.",
    ],
  },
  {
    version: "0.148.0",
    date: "2026-12-11",
    items: [
      "Meet `Astra 6.3` and `Astra 6.3 Fast`. Pick them in the model panel and go. Your saved `Astra 6.2` choices keep working exactly as they did.",
      "The workspace got a fresh layout. A new side panel puts your `Git` changes one click away, a waiting strip shows what I am holding for you, and selecting text in a reply now gives you quick actions right there.",
      "`Play` got a cleaner sidebar and a tidier projects pane, so jumping between your channels and projects feels lighter.",
    ],
  },
  {
    version: "0.147.3",
    date: "2026-12-11",
    items: [
      "No more endless reconnect loops. When a connection to your model drops, I now start the next attempt on a completely fresh line instead of retrying the broken one, so a hiccup costs you `1 retry` instead of all `10`. Every model gets this, from `GPT` to `Claude`.",
    ],
  },
  {
    version: "0.147.2",
    date: "2026-12-11",
    items: [
      "I fixed a connection bug that could leave `Claude Sonnet 5.5` hanging mid-reply, including when you start a `Goal` from Code. You don’t need to sign in again.",
    ],
  },
  {
    version: "0.147.1",
    date: "2026-12-10",
    items: [
      "Your phone can now run the show. Pair it in `Settings` with a QR code, start new sessions from it, and watch your phone's messages appear live on the desktop. Two copies of me on one computer no longer drop each other's phones.",
      "`Proof` is here: I capture evidence that my work really does what it should, and you can import your `MCP` servers straight from your other apps. I also fixed `MCP` tools that broke on OpenAI and a sign-in secret that went to the wrong scope.",
      "`Play` got a memory and a personality. Your captain remembers facts and rules you tell it, each coder has its own animated critter, and a live working line shows who is doing what. Replies no longer vanish mid-turn, and you can drag channels into the order you like.",
      "A new dot-face icon shows up across the app, installers and launch splash, and `CLAUDE.md` is now the default project context file, with `AGENTS.md` as the fallback.",
    ],
  },
  {
    version: "0.147.0",
    date: "2026-12-09",
    items: [
      "Your Google AI plan now runs EZ Coder sessions, Goals and Play the way Google allows. Pick `Antigravity` and I drive Google's own `agy` app, hand it my tools, and route every permission it asks for through my safety rules. I go easy on your account too: at most `3` agy sessions at once, no automatic retries, and a clear appeal link if Google ever pauses it.",
      "I retired the old `Sign in with Google` option for Gemini, along with the Claude models that came through it, because Google's terms only allow that login inside its own app. Gemini now runs on a Google AI Studio key, and the outdated `Continue with Gemini` button is gone.",
    ],
  },
  {
    version: "0.146.1",
    date: "2026-12-09",
    items: [
      "Your other machines can run `docker compose` test stacks with a single switch: run `ezcoder node config --compose on` there and it takes effect right away, no restart. I also only send compose jobs to machines that allow them, and tell you the exact command when none do.",
    ],
  },
  {
    version: "0.146.0",
    date: "2026-12-08",
    items: [
      "`Workbench` can now drive your app's own actions directly: I wire a small adapter into the app, then create, read and check things through the same code and login rules your UI uses, in milliseconds instead of a browser run. Anything about how the app looks still gets a real browser check, and a direct check never passes as one.",
      "Your other machines are more dependable. Helpers there start reliably again, jobs can build and run Docker images inside their own private Docker, and a shared subscription login is lent for a short time instead of copied, so neither machine signs the other out.",
      "Helpers, goal workers and Play jobs can now keep going for up to 6 hours on big tasks. If one stops making progress for 20 minutes, I stop it and tell you why.",
    ],
  },
  {
    version: "0.145.1",
    date: "2026-12-08",
    items: [
      "Your machines list now tells you when a machine is set to `Docker only`, which means it skips Play, Goals and Code helpers, and I stopped sending work there just to have it bounced. One command, `ezcoder node config --docker-only off`, opens it back up for everything.",
    ],
  },
  {
    version: "0.145.0",
    date: "2026-12-08",
    items: [
      "`Play` now puts your whole `Fleet` to work. When another of your machines is free, I hand it the job, bring the changes back to the job's branch on this computer with the report and screenshots, and show you where each one ran. Free machines also mean more jobs run at once, and anything risky over there still waits for you as a decision.",
    ],
  },
  {
    version: "0.144.1",
    date: "2026-12-08",
    items: [
      'Claude and Gemini over your Google sign-in no longer say "usage limit reached" when Google is only busy. Short capacity throttles are now retried for a few seconds, and if one persists the message says Google is throttling, not that your quota is gone.',
      "Fixed replies that failed with a parse error when Google sent two lines of data in one chunk.",
      "Play's built-in service now reports the real EZ Coder version instead of 0.0.0.",
    ],
  },
  {
    version: "0.144.0",
    date: "2026-12-07",
    items: [
      "Your Google sign-in now unlocks Claude too. `Claude Opus 5.5 (Google)` and `Claude Sonnet 5.5 (Google)` show up under Gemini, kept apart from your Anthropic Claude models, and run on your Google plan with `low`, `medium` or `high` thinking.",
      "Play can now run as a background service that keeps going after you close a window, and can start when you log in. Objectives get their own channel, jobs work in their own worktrees, risky steps wait for your approval, and the evidence each job collects, screenshots and videos included, comes back in one export.",
    ],
  },
  {
    version: "0.143.0",
    date: "2026-12-07",
    items: [
      "Gemini is all Gemini 4 now. The picker lists `Gemini 4 Hydrogen`, `Neon` and `Carbon`, the older 3.x models are gone, and Hydrogen is the new default. If you had an old Gemini model saved, you'll land on Hydrogen automatically.",
      "You can finally dial Gemini's thinking down. It used to be stuck on `high`; now you can pick `low`, `medium` or `high`, so quick questions come back faster.",
    ],
  },
  {
    version: "0.142.0",
    date: "2026-12-07",
    items: [
      "The `Studio` layout just got a huge glow-up. Switch it on in `Settings` and your chats now draw charts, math, Mermaid diagrams and code previews right in the reply, a `$` picker drops any skill into your message, and a new sidebar keeps what's running `Now` up top and everything else quietly below.",
      "Sessions open faster and feel smoother. I cut the jumps and stalls when you switch sessions or modes, so restored chats land settled and the sidebar glides instead of jerking around.",
      "I tightened up the plumbing too. Skills you add mid-session now reach new chats right away, and closing a session fully shuts down its MCP servers instead of leaving them running in the background.",
    ],
  },
  {
    version: "0.141.0",
    date: "2026-12-06",
    items: [
      "I put `Gemini` right in your model picker. Choose `Google subscription` to open a separate coding session, or use `Continue with Gemini` to review and send a summary and selected files without touching the original conversation.",
      "I added `Google AI Studio` keys for switching to Gemini without leaving your current conversation. Pick a Gemini model in Code, Goals, Chat or Motion and keep going where you left off.",
    ],
  },
  {
    version: "0.140.0",
    date: "2026-12-06",
    items: [
      "Google Antigravity sessions are here. Hit `Google Antigravity` on the home screen, pick a project, sign in with your personal Google account, and let Google's coding agent tear through your work. It rides your `Google subscription`, so there is no extra API key or bill to think about: permission requests pop up right in the app for a one-click allow or reject, and the menus only show the picks your account actually has.",
      "Prefer a terminal? `ezcoder antigravity` fires up the official `agy` CLI right from your project folder.",
      "I also hardened the `Eyes` probes so tricky file paths and arguments no longer trip them up. Your background checks just work.",
    ],
  },
  {
    version: "0.128.1",
    date: "2026-12-06",
    items: [
      "Your `GPT` models now actually finish what they start. I taught them to shrug off those sneaky 'almost done' notes, never claim victory over work they haven't done, and fix blockers they can fix themselves instead of punting the task back to you.",
      "A run can no longer end with `Fleet` jobs and check results still sitting unread. I collect every result and close the whole chain before I call it done.",
    ],
  },
  {
    version: "0.128.0",
    date: "2026-12-05",
    items: [
      "Your Fleet agents can now test apps the way a real user would. The new `Workbench` tool drives actual Chromium interactions — clicking buttons, filling forms, verifying visible outcomes — and only counts as a genuine user journey when the proof checks out.",
      "GPT models no longer bail early when there's work left to do. They keep going through edits, checks, and verification instead of handing you a to-do list.",
      "Fleet remote agents got smarter: they see whether your app is actually serving HTTP (not just running), use your project's real E2E startup script, and bring back screenshots as evidence — even when a check fails.",
      "`Studio` picked up Ken's latest polish: smoother session switching, a hold-to-quit guard so you don't lose work, and a close confirmation when things are still running.",
    ],
  },
  {
    version: "0.127.1",
    date: "2026-12-04",
    items: [
      "`Studio` got a fresh coat: pixel icons, a `+` on the icon rail for anything new, a sidebar search that's always ready, and sessions that open noticeably faster from the sidebar.",
      "Switching sessions now brings back exactly where you were, and any background commands a closed session left running get stopped so they don't eat your machine.",
      "When an update relaunches the app without installing, I now tell you so instead of leaving you guessing.",
    ],
  },
  {
    version: "0.127.0",
    date: "2026-12-04",
    items: [
      "Your fleet now does the fixing. `Fix all` sends each fix and its checks to a free paired machine, and any single fix from the `Feature map` starts as a background agent over there, so your computer stays free. No fleet, or every machine busy? Everything just runs here like before.",
    ],
  },
  {
    version: "0.126.0",
    date: "2026-12-03",
    items: [
      "Pick your layout. The classic EZ Coder window stays the default, and you can now switch to `Studio`, an app-style layout with a sidebar, background sessions and session rename, under `Settings` > `Layout`. Switch back any time; every window follows.",
      "New in Studio: `Fix all` works through your open issues on its own branch while you keep chatting, the feature map shows what each part of your app does, and pull requests show up as cards you can act on.",
      "Find old chats faster with session search, get a desktop notification when a long job finishes, and ship a branch from the git panel in one click.",
      "Under the hood, I picked up the latest engine improvements from GG Coder, the project EZ Coder grew out of. Your fleet, Goals, sign-ins and checks all work as before.",
    ],
  },
  {
    version: "0.125.2",
    date: "2026-12-01",
    items: [
      "No more screen flicker with lots of windows open. Only the window you're working in animates its farm now; the others hold a still picture and update once a second, so you still see who's working where.",
    ],
  },
  {
    version: "0.125.1",
    date: "2026-12-01",
    items: [
      "Fixed a fleet hiccup that could flood a paired machine with copies of the same job. Jobs now get queued once, every time, no matter what kicks them off.",
    ],
  },
  {
    version: "0.125.0",
    date: "2026-12-01",
    items: [
      "GPT models no longer stop halfway with a quick status update. I made them keep working until the job is actually done, so `GPT` agents finish what they start across every EZ Coder mode.",
    ],
  },
  {
    version: "0.102.1",
    date: "2026-11-30",
    items: [
      "Tightened up this release so the terminal version of EZ Coder starts cleanly for everyone who installs it from npm. Everything from `0.102.0` is still here.",
    ],
  },
  {
    version: "0.102.0",
    date: "2026-11-30",
    items: [
      "Running lots of sessions at once no longer drags your machine down. When memory gets tight, I hold heavy commands until there's room, and parallel test runs share your CPU instead of each grabbing all of it.",
      "See where your memory goes. Each window now shows a `memory` chip with what that session is using, and one click lists every session heaviest first.",
      "No more leftover dev servers and browsers after a crash. Next time I start, I clean up anything a closed session left running.",
      "Ask any helper for a picture. Every helper that makes changes can now use `generate_image`, and `EZ Goals` hands image work straight to a builder.",
      "Smoother everyday flow: sign-in can be cancelled cleanly, your chosen model sticks when you start or resume, recovered windows pick up where they left off, and silence cuts in `Premiere` keep every segment.",
    ],
  },
  {
    version: "0.101.0",
    date: "2026-11-30",
    items: [
      "`GLM-5.4` is here and it's your new GLM default. It sees images on its own, so it skips the extra vision servers and gets to work faster. `GLM-5.3` is still there with simpler thinking levels.",
      "Long sessions got cheaper and quicker. I stopped three things that quietly threw away your prompt cache mid-conversation, so more of every long chat stays cached.",
      'The app no longer gets stuck waiting on a request that never answers, and I stay on track after you answer a question or a long chat gets summarized. Fewer spinners, fewer "wait, where was I" moments.',
      "The `browser` tool sets itself up. The first time it needs Chromium, I download it for you instead of stopping with install steps.",
      "`EZ Goals` workers can now make images with `generate_image` instead of hacking together their own scripts.",
      "Updating a machine with `ezcoder fleet update` now waits until it's back online on the new version, and on Linux it gets past admin-rights install errors on its own when it's allowed to.",
    ],
  },
  {
    version: "0.100.0",
    date: "2026-11-29",
    items: [
      "Your machines now share the work on their own. A machine that's short of memory or already flat out stops taking new jobs until it calms down, and your own computer gets the same protection, so it stays responsive.",
      "I learn how long each kind of job takes, so the longest work starts first and the whole batch finishes sooner. When this computer is already running 8 helpers, the next one starts on a free machine instead of failing.",
      "New `ezcoder fleet report` shows what ran where, how long work waited, what a machine dropping out cost you, and plain advice on whether another machine would help.",
    ],
  },
  {
    version: "0.99.3",
    date: "2026-11-29",
    items: [
      "Your Xiaomi Token Plan now unlocks `MiMo-V2.6-Pro-UltraSpeed`. Xiaomi added it to the `Pro` and `Max` plans for a limited time, so I use your plan key first and only reach for API Credits if that's all you have. Older logins work too: I send every key to the right place automatically.",
    ],
  },
  {
    version: "0.99.2",
    date: "2026-11-28",
    items: [
      "When one of your other computers says no, you now hear exactly why. Fleet commands show the machine's own answer instead of a vague `server error`, and if a machine can't update itself because it needs admin rights, I spell out the one command that fixes it for good.",
    ],
  },
  {
    version: "0.99.1",
    date: "2026-11-28",
    items: [
      "Helper agents on your other computers really get going now. I tested Fleet on a real Windows PC and fixed the snag that stopped agents and Goal workers from starting there. Before an agent sets off, I also check that the machine is signed in to the right AI provider and tell you exactly how to fix it if it isn't.",
      "Fleet is easier to find your way around. `ezcoder fleet --help` and the other machine commands now show their own options, `fleet nodes` lists which AI logins each machine has, and test runs on other machines build your project first so they don't fail before they start.",
    ],
  },
  {
    version: "0.99.0",
    date: "2026-11-28",
    items: [
      "All your computers now work as one big team. Every machine's slots go into a single pool for tests, builds, helper agents and Goal workers, so I can run `6` test shards on one beefy PC, one on each of six machines, or any mix you like. When everything is busy, new work simply waits its turn instead of failing.",
      "Adding a machine is now a two-minute job. Open the new `Machines` panel, copy the setup line for Linux, Windows or macOS, type the short pairing code it prints, and I check that machine top to bottom and tell you exactly how to fix anything that is missing. The panel shows how busy every machine is and lets you remove one, give it a new key or share your model login.",
      "Goals can now run on your other computers. I can send Goal workers and the final check to a node, and I never quietly mix up two workers' edits to the same file. You can even hand a whole Goal to a machine with `ezcoder goals host` and close your laptop; the result lands on its own branch.",
      "Your machines are locked down tighter. A node can refuse anything outside Docker, deploy secrets live in the system keychain, agents only see a short list of safe settings, and you can turn on encrypted connections with certificate pinning. Fleet jobs also show up in the activity area with their logs one click away.",
    ],
  },
  {
    version: "0.98.0",
    date: "2026-11-24",
    items: [
      "Your other computers can now do real work for me, not just run tests. Set one up with `ezcoder node` and connect it over Tailscale, then I can run builds, browser tests, video renders and deploys there and bring the results back to you. Deploys still wait for your tests to pass.",
      "Got a machine with a good graphics card? I can start a local AI model on it, and it shows up in your model list automatically. I can also spin up dev environments and remote browsers on your machines, and send helper agents to work there with `spawn_agent`. Their changes come back to your folder.",
    ],
  },
  {
    version: "0.97.0",
    date: "2026-11-24",
    items: [
      "Background tests can now spread across as many computers as you like. Set up a Linux box or a Windows PC once and I'll find it on my own, then send each job to whichever machine has a free slot and enough memory and CPU. If a machine drops out mid-run, I move the job to another one. Run `ezcoder validate workers` to see how busy each machine is.",
    ],
  },
  {
    version: "0.96.0",
    date: "2026-11-23",
    items: [
      "Your tests now run in the background while we keep talking. Just ask me to `validate` a commit and I queue the checks, keep working with you, and tell you the moment they pass or fail. Got a spare PC or a cloud runner? Add it once with `ezcoder validate add-worker` and every project can send its heavy test runs there.",
    ],
  },
  {
    version: "0.95.1",
    date: "2026-11-20",
    items: [
      "I tightened up the new `browser` tool so it always ships with the browser engine it needs, so clicking through your app works right out of the box.",
    ],
  },
  {
    version: "0.95.0",
    date: "2026-11-19",
    items: [
      "I can now test your app like a real person. The new `browser` tool clicks through pages, fills in forms, checks what shows up and takes screenshots, then tells you about any console or network errors it hits along the way.",
      "Fresh Google models just landed: `Gemini 4 Hydrogen`, `Argon` and `Carbon`, plus the speedy `Gemini 3.6 Flash`, each with proper thinking control.",
      "Helpers I hand work to now think as hard as you asked me to, and my `/commit` reviewer has to read your whole change before it gives the all clear. When you ask me something, you get a full answer, not just a question card.",
      "The app now talks to its own engine directly, even when your computer runs through a proxy, so it starts up reliably on more networks.",
    ],
  },
  {
    version: "0.94.0",
    date: "2026-11-18",
    items: [
      "Meet `Live Preview`. Hit the new `Preview` button and your running app opens right next to the chat. Point at any element on the page and I know exactly which part you mean, so changing the look of your app is as easy as clicking it.",
      "The newest OpenAI models just landed: `GPT-6.2 Sol` is now the default and `GPT-6.2 Astra` is right beside it, both with a Fast option. Older picks you no longer need are gone, and your saved chats move over on their own.",
      "`Autopilot` now answers my own check-in questions for you, so long jobs keep moving while you are away. Long chats also summarize more reliably and pick up right where they left off.",
      "More ways to plug in. You can sign in with `OpenCode Go` or OpenCode pay-as-you-go, and connect MCP tools that run as shell commands.",
      "I cleared out a pile of unused code, so EZ Coder is lighter and steadier everywhere, including on Windows and Mac.",
    ],
  },
  {
    version: "0.93.0",
    date: "2026-11-10",
    items: [
      "The engine got a serious tune-up. I made every run leaner and smarter about what it keeps in memory, so long sessions feel faster, cost less and stop getting cut off when `Claude` thinks for a long time.",
      "You can now run your own commands right from the chat. Start a message with `!` to run it in your project, pick from the commands you use most, and choose whether EZ Coder sees the output.",
      "Attachments got way more useful. Drop in big files, PDFs and EPUBs and I read the text for you, with tidy file chips on every message so you can see exactly what you sent.",
      "Image generation can now make animated `GIF` loops. You get a live progress card while it works and a save button on every image so keeping your favorites takes one click.",
      "Fresh models just landed, including `Claude Fable 5.2`, `GPT-6.1 Terra` and `MiniMax M3.1 Flash`. Chats now show their own title up top, and if an update ever fails you get a clear `Retry` instead of silence.",
    ],
  },
  {
    version: "0.92.4",
    date: "2026-10-25",
    items: [
      "Grok subscription chats work again. I updated the way I identify myself to xAI so `Grok` stops failing with an error and you can get back to building.",
      "Everyday terminal output got leaner. I trim the boilerplate from things like `git log`, `git status` and passing test runs, so the agent reads less and answers faster.",
      "Code changes land faster. I now ask for each edit in a single command and show the agent your project files up front, so it opens the right files on the first try.",
    ],
  },
  {
    version: "0.92.3",
    date: "2026-10-21",
    items: [
      "The engine just got a big upgrade. I pulled in the latest improvements from the upstream framework, so everything under the hood is sharper, steadier, and ready for more.",
      "Adding to your task list is now smarter. A new `task-list` skill writes each task as a clear, standalone prompt that can run all on its own.",
      "I cleaned up the model picker. The older `Claude Opus 5` is retired so `Claude Opus 5.5` leads the way without clutter.",
    ],
  },
  {
    version: "0.92.2",
    date: "2026-10-16",
    items: [
      "The classic EZ Coder layout is back. I heard you loud and clear, so I retired the `Deck` and brought back the familiar workspace you know, while keeping every engine upgrade, including fast mode for `Claude Opus 5.5` and `Codex GPT-6`.",
    ],
  },
  {
    version: "0.92.1",
    date: "2026-10-15",
    items: [
      "Fast mode is here for `Claude Opus 5.5` and `Codex GPT-6`. Sign in with your subscription and I will give you the quicker versions, so answers land sooner.",
      "Projects now reopen every time. If the model you last used has no login, I no longer get stuck and your project just opens.",
      "The Deck panels behave. `Esc` closes them cleanly, Usage and Model show their `esc` hints, and Goal settings have room to breathe.",
    ],
  },
  {
    version: "0.91.1",
    date: "2026-10-14",
    items: [
      "The `About` tab now looks the way I built it. Little Nolan sits beside his intro instead of stretching across the whole page, with your buttons right next to him.",
      "The `CI` status in your Git panel finally matches everything around it. It is the same size as `Open on GitHub` and lines up neatly beside it.",
    ],
  },
  {
    version: "0.91.0",
    date: "2026-10-14",
    items: [
      "Updates now arrive like a level up in an arcade. A pixel `Update` key pops up on your home screen and along the bottom of your window, turns into an XP bar with the little builder running across it while it downloads, and bursts into pixels at `100%`. I also fixed the old button going see-through when you pressed it.",
      "Say hi in the new `About` tab at the end of Settings. Little Nolan introduces himself, and a calendar shows every desktop release so far, one square per day. Point at any day to see what changed, and find me on `Skool` and YouTube right there.",
      "Settings feels a whole lot smoother. The tabs glide over in one easy motion instead of hopping around, and every page opens fully loaded, so you never catch it flickering half-ready first.",
      "The `What's new` window now matches your theme. Its stories sit on the same cards as the rest of the app, so everything reads clearly in both `Light` and `Dark`.",
      "Home got a tidy up. `Goals` wears a little Beta tag, and your version number now sits right beside What's new.",
    ],
  },
  {
    version: "0.90.1",
    date: "2026-10-14",
    items: [
      "Tables and code finally get room to breathe. `Tables`, `code blocks` and Nolan's prompt blocks now stretch across the whole chat, so columns stop squishing and long lines stop wrapping into a mess, while your reading text stays at a comfy width.",
    ],
  },
  {
    version: "0.90.0",
    date: "2026-10-14",
    items: [
      "Meet the `Deck`, a brand new home for everything at the bottom of your window. Your model, usage, background tasks, radio, notes and checklist now open right where you type instead of floating over your chat, so even a tiny window keeps the whole conversation in view. And whatever you were typing stays safe while you look around.",
      "Your project's Git story now lives one tap away. The new `Git` panel shows every changed file with its line counts, plus your open pull requests and issues on GitHub, and opens the repo in a single click.",
      "Picking a model is now instant and fun. Type something like `opus55` or `kimi code` and the right one pops up from the whole list, and you can jump straight to any thinking level with a simple row of dots instead of clicking through them one by one.",
      "EZ Coder now comes in `Light` and `Dark`, or `Auto` to follow your Mac or PC. Flip it once and every open window switches with you, all wearing a crisp new font.",
      "Everything just feels smoother. Your project, chat and goal lists show up instantly on every return visit, numbered steps keep counting right past code blocks, typed arrows turn into real ones, and a goal running on your phone never gets started twice on your desktop.",
    ],
  },
  {
    version: "0.89.0",
    date: "2026-10-13",
    items: [
      "You'll never wonder if `Goals` is still working again. A little storybook pill in the corner of the farm tells you exactly what I'm doing, like `Reading search.ts`, with a live timer, and I pop a thought bubble over my head while I think or need you.",
      "The `Goals` farm finally has a voice. Every critter, tree, well and hen you poke makes its own cozy sound, about `80` hand-tuned ones in all, and your sound toggle mutes them along with everything else.",
      "Searching your code is blazing fast, even in giant projects. I spread every search across your CPU cores and skip folders like `node_modules` without looking inside.",
      "Attach a repo to a goal and its own slash commands come along. They show up in the `/` menu and run just like your project's own.",
      "Claude `Opus 5.5`, `Sonnet 5.5` and `Haiku 5.5` now start fresh chats at `medium` effort, so answers come faster and cost less. Any level you already picked stays put.",
    ],
  },
  {
    version: "0.81.7",
    date: "2026-10-12",
    items: [
      "Your `Goals` crew got sharper. Builders, researchers and checkers can now study real open-source code with `Steroids` before they write a line, so the work lands right the first time.",
      "Settings got tidier. `Steroids` shows its disk size cleanly, your project folder saves itself, and the `Keep awake` label is shorter.",
      "Window auto-arrange now fits every cell perfectly on Windows, no more overflow past the edges.",
    ],
  },
  {
    version: "0.81.6",
    date: "2026-10-12",
    items: [
      "Meet `Goals`. Hand me a big objective and a crew of critter workers heads out across a little farm to get it done, while you watch the props come alive. When it wraps up, a finish card shows you what landed.",
      "Updates now arrive with a cozy `critter meadow` banner and little ready and error sounds, so you always know when a new build is waiting.",
      "Writing files got friendlier. Overwrites just work, and I back up anything unseen they would have removed so nothing vanishes on you.",
      "Long sessions stay smooth. Adding folders mid-chat no longer scrambles your cache or trims tool output too early.",
    ],
  },
  {
    version: "0.81.4",
    date: "2026-10-11",
    items: [
      "I brought in the latest engine upgrades. `Claude` edits recover from messy instructions, flaky provider hiccups now retry on their own, and the built-in `/commit` command runs your checks before it saves.",
    ],
  },
  {
    version: "0.81.3",
    date: "2026-10-08",
    items: [
      "I trimmed the agent's upfront tool instructions. Your chats can get to work with fewer setup tokens.",
      "I made `Claude` edits more dependable when instructions arrive tangled. I keep the same file-matching safeguards instead of guessing what to change.",
      "I made background windows take a breather. Critters and scenery pause when you aren't looking, and windows on the same project now share their `Git` checks.",
      "I cleaned up after opened links and project files, so clicking them no longer leaves invisible extra processes behind.",
      "I rebuilt `What's new` around a campfire full of critters. Fresh improvements stay up front, with earlier updates tucked below.",
    ],
  },
  {
    version: "0.81.2",
    date: "2026-10-06",
    items: [
      "I added a project `Checklist` that tracks what is done and what is next, and I recover from errors and hand off plans much more smoothly so big tasks finish cleaner.",
      "Chat errors look friendlier now. The `15` critters vary and stay put when you reopen a chat, and failed loads show a clear message instead of an empty list.",
      "OpenAI `Ultra` reasoning is tuned up, and I fixed stale cancelled statuses and attachment send hiccups so everything feels steadier.",
    ],
  },
  {
    version: "0.81.1",
    date: "2026-10-05",
    items: [
      "Edits got way faster. I taught the agent to change many spots in a file in one go, so you wait through fewer back and forth steps and spend less per task.",
      "Subagents no longer crash on startup, and OpenAI and `Gemini` models behave better with cleaner requests and leaner prompts.",
    ],
  },
  {
    version: "0.75.2",
    date: "2026-10-04",
    items: [
      "`Motion` got a big upgrade. I added sound cues, motion blur, music that fits your cut, reference study and a deeper kit of moves, so your videos come out sharper and more polished.",
      "Replies now stream in as clean, live `markdown`, and new floating controls let you jump to the newest message or back to a chat in one tap. The home screen also got a fresh scenic look with a critter roster.",
      "I can debug for real now. A new `debug` tool lets me set breakpoints and inspect running code, and I point to the exact tests that cover what I changed so I verify faster.",
      "Turns got faster. I dropped the extra review passes between steps, so I get to your answer sooner while still checking my work before I stop.",
      "I locked things down tighter. Stronger guards around shell, git and workspace writes, safer handling of passwords in URLs, and fixes for Windows paths keep your machine and your projects safe.",
    ],
  },
  {
    version: "0.75.1",
    date: "2026-10-01",
    items: [
      "Worktrees got a lot more dependable. I fixed cleanup so a leftover `worktree` outside the managed folder gets removed properly, and I made sure your own `.ezcoder` commands come along into every new one.",
      "Windows users, I fixed the launch so `npm` starts cleanly every time. No more setup scripts tripping on the first step.",
    ],
  },
  {
    version: "0.75.0",
    date: "2026-09-29",
    items: [
      "I turned EZ Coder into a video maker. A new `Motion` button sits right on the home screen, and it opens a workspace that ships bundled with fonts, sound effects, music and a whole style library. Pick a starter like `Make a split-text opener` and I build it, render it, then check the result before it comes back to you.",
      "`Claude Sonnet 5.5` is your new default. It keeps the `1 million` token memory and the exact price of the Sonnet it replaces, and it thinks harder than ever once you push it up.",
      "The picker just got a lot deeper. Kimi K2.8 Preview, DeepSeek V4.1 Flash, Fugu Max and `Qwen3.8 Max` all joined the lineup, and every one of them happily takes an image from you.",
      "Settings got a full glow-up. I rebuilt the screen with cleaner headers and sections, gave every modal a proper home inside it, and freshened the whole app with a new glass finish.",
      "Squashed a batch of annoyances. Closing a window no longer strands the rest of them off screen, big edits and long silent thinking no longer get cut off mid-run, those blank yes/no prompts are fixed, and no tool fires twice anymore.",
    ],
  },
  {
    version: "0.74.0",
    date: "2026-09-23",
    items: [
      "I gave EZ Coder a smoother rhythm. Screens now crossfade, and new messages rise into the chat while old conversations open instantly.",
      "I made the little things easier to use: clearer text, helpful tooltips, visible keyboard focus, and layouts that fit narrow windows. `Plan Review` now keeps your focus on the plan instead of accidentally accepting it.",
      "I made tool output safer for your keys without sacrificing your work. I hide credentials printed by tools, and I stop `[REDACTED]` placeholders from overwriting real secrets in your files.",
      "Your custom `skills` and agents now understand longer, richer descriptions. I also keep your original request in view after long chats get condensed, even when you attach images or video.",
      "I cleared retired `GPT-5.6` models out of the picker so the latest `GPT-6` lineup is easier to find.",
    ],
  },
  {
    version: "0.73.0",
    date: "2026-09-22",
    items: [
      "OpenAI's newest models just landed. I made `GPT-6 Sol` your default the moment you pick OpenAI, so every chat starts on the sharpest mind in their lineup, and `GPT-6 Luna` joins the picker as the quick, cheap tier.",
      "Your background helpers just got faster and cheaper. I route the lightweight ones to `GPT-6 Luna`, and when you push `GPT-6 Sol` up to `Ultra` it spins up parallel helpers on its own instead of grinding through one task at a time.",
    ],
  },
  {
    version: "0.72.1",
    date: "2026-09-22",
    items: [
      "Fixed the error that blocked `Claude Opus 5.5` for some of you. Anthropic asks for an up to date client before it will run a brand new model, and I was holding yesterday's version for up to a day, so you got turned away through no fault of your own. I now keep myself current, and if I ever am turned away I learn the version I need and retry straight away instead of leaving you stuck.",
    ],
  },
  {
    version: "0.72.0",
    date: "2026-09-22",
    items: [
      "Long conversations stopped dragging. On big chats you were quietly paying a `45 to 70 second` tax on every single message while the model re-read your whole history, and sometimes the turn got killed mid-thought and started over from cold. I now tidy up your context before it ever gets that heavy, and I give a genuinely big prompt the time it needs instead of pulling the plug on it.",
      "`Claude Opus 5.5` is your new default, and it is the best deal in the lineup. You get a `1 million` token memory and sharper long-horizon coding for less money than the Opus it replaces. It decides how hard to think on its own, and you can still push it all the way up whenever you want more.",
      "I added `Grok 4.7` and the full `MiMo-V2.6` family, and these ones can actually watch. Hand them a screenshot or a video of the bug and they will look at it with you. Retired models get swapped out cleanly, so nothing breaks when you reopen an old session.",
      "Your agent now builds interfaces out of real, battle-tested component libraries instead of inventing every button from scratch. You get UI that looks right and behaves right on the first pass, with a lot less back and forth from you.",
      "Squashed a batch of annoyances. Scratch files now behave the same on Mac, Windows, and Linux, and images your tools produce finally show up properly in the conversation instead of vanishing.",
    ],
  },
  {
    version: "0.71.0",
    date: "2026-09-22",
    items: [
      "Opening a second window on a busy project just works now. It used to refuse the moment another agent had unsaved work, which was basically always, and left you staring at a red error. You get your `own copy` on its own branch every time, and the work in your other window is never touched.",
      "Your copy arrives ready to run. I carry your local settings across, `.env` included, then install the project's packages for you, so your agent can build and test the second it lands instead of tripping over a missing folder. If an install ever does fail, I tell you up front instead of letting you find out the hard way.",
      "Agents you send off to work in parallel stay properly separated. When a project was busy, a helper agent could quietly end up back in your folder, editing the same files underneath you. Now each one gets its own copy, fully set up, so they keep out of each other's way.",
    ],
  },
  {
    version: "0.70.1",
    date: "2026-09-21",
    items: [
      "Twelve windows now behave. Flipping to page `2` lands every window in its slot in one clean motion, with no flashing, no half a page showing up, and no snapping back to page `1` on its own. Closing a window on the second page closes exactly that window, and when a page empties out I drop you back to the one that still has your work on it.",
      "Xiaomi got a serious upgrade. The `MiMo-V2.6` series replaces V2.5 across the board, and the flagship reads your images and video itself now, so you stop switching models just to share a screenshot. `MiMo-V2.6-Flash` quietly handles the background jobs at a lower rate, so the big runs cost you less.",
    ],
  },
  {
    version: "0.70.0",
    date: "2026-09-21",
    items: [
      "Run twelve agents at once. The new `12 windows` layout keeps six on screen where you can actually read them and parks the other six on a second page, so nothing shrinks into a useless sliver. Tap `Cmd/Ctrl+1` and `Cmd/Ctrl+2` to flip between the pages, or pick one straight from the layout menu.",
      "Windows users, your branch list stays clean now. When a project copy got deleted out from under me, its branch used to linger forever with nothing attached to it. I match those leftovers to their owners properly, so they get cleared away like they always should have.",
    ],
  },
  {
    version: "0.69.0",
    date: "2026-09-20",
    items: [
      "The status line stopped being vague and started telling you the truth. Instead of a cheerful sign-off on everything, you now see what actually happened: `Checks passed`, `Checks failed`, `Verification incomplete`, or `Your decision needed`. When something was written but never proven, it says so plainly instead of letting you assume it works.",
      "My review no longer stacks a second bar under your task. It runs in the same row you are already watching, so a long review reads as one calm line instead of two spinners fighting for space, and the tokens it spends are counted in with the rest of the task.",
      "I got harder to fool about the word done. A green build is no longer enough for me to call your request finished. I check the work against what you actually asked for, including what happens when things fail or get cancelled, and when I find gaps I hand them all over at once instead of letting you discover them by asking if it is done five times.",
      "Slash commands now respect the words you type after them. Your own wording no longer gets thrown away in favour of the command's built-in text, so a command plus your instructions does what you actually wrote.",
    ],
  },
  {
    version: "0.68.0",
    date: "2026-09-20",
    items: [
      "Open the same project in a second window and it now gets its own private copy on its own branch, so two agents can never scribble over each other. The best part is you never clean up after it. The moment a copy has nothing left in it, it vanishes on its own. Anything still holding unsaved or unmerged work stays right where it is and tells you exactly what it is guarding.",
      "Your agents can finally work in parallel for real. Hand a subagent `isolate` and it gets a whole copy of your repo to tear through, free to touch any file it needs. If it commits, you keep the branch. If it does not, the copy disappears like it was never there.",
      "Every spare copy is now visible in one place. The project picker lists what each one is holding in plain words, like `2 unsaved files`, and clears out the empty ones in a single click. Nothing with real work inside it ever goes without you saying so twice.",
    ],
  },
  {
    version: "0.67.0",
    date: "2026-09-19",
    items: [
      "Long conversations no longer make you wait. EZ Coder now tidies its own memory in the background the moment a reply lands, so the pause you used to hit mid chat is gone and your next question starts instantly.",
      "The deep thinkers stopped overthinking. `GPT-6 Astra` and the `GPT-5.6` family now start at the effort their makers intended instead of pinned at the ceiling, and they answer in tighter prose. First replies come back dramatically faster and burn far less of your usage.",
      "Planning is quick again. `Plan mode` is read only exploring, so I capped its reasoning at `medium`. You get your plan in a fraction of the time with none of the quality lost.",
    ],
  },
  {
    version: "0.66.1",
    date: "2026-09-16",
    items: [
      "EZ Coder feels more alive while it works. I added `thinking orbs`, animated working beams, and polished metallic controls without weighing down startup.",
      "Long sessions stay focused and easier to understand. Use `/compact` to preserve the topics you care about, or `/diagnose` to see what a session is doing.",
      "Edits and final checks are more dependable. I hardened repeated replacements, carried failing tests through summaries, and made verification evidence survive complicated runs.",
      "A new `refactoring skill` helps EZ reshape code safely with behavior-preserving, test-guarded steps.",
    ],
  },
  {
    version: "0.3.0",
    date: "2026-09-10",
    items: [
      "Image generation just leveled up. I moved you onto `GPT Image 2.5` so the pictures EZ makes come back sharper, cleaner, and closer to what you asked for.",
      "The `Prompt Enhancer` now protects your intent. It keeps every detail you spelled out instead of smoothing your request into something generic.",
      "Finishing work is more trustworthy. I fixed the order of the final checks so EZ verifies its work properly before telling you a job is done.",
      "Dev servers start smoother. EZ waits until your server is genuinely ready instead of jumping the gun, so previews stop failing for no reason.",
      "The engine got lighter. I trimmed dead weight out of the download so installs and updates land faster.",
    ],
  },
  {
    version: "0.2.1",
    date: "2026-09-08",
    items: [
      "Your workspace now shows `GitHub CI status`, so you can see whether your latest checks passed without leaving EZ Coder.",
      "I tightened `completion checks`: fresh test evidence and an independent review help catch unfinished work before EZ calls it done.",
      "EZ can now recognize when it is `going in circles`, even when each attempt looks different, and pause to rethink its approach.",
      "Optional screens now use `on-demand loading`, keeping more code out of the app's initial load.",
    ],
  },
  {
    version: "0.1.69",
    date: "2026-09-05",
    items: [
      "Meet `GPT-6 Astra`, with deeper thinking and a massive context window. I tuned every limit so your longest, toughest builds stay sharp.",
      "Long-running work is steadier now. I fixed background tasks, process cleanup, and compaction edge cases that could stall or crash a session.",
      "The `Prompt Enhancer` now handles rich instructions cleanly, so your polished prompts arrive intact and ready to run.",
      "Big conversations stay smooth. I cut wasteful processing and tightened oversized prompts so EZ Coder keeps moving without cooking your machine.",
    ],
  },
  {
    version: "0.1.68",
    date: "2026-09-02",
    items: [
      "I fixed the `window arranger` menu so every layout and display option receives clicks again, even when the menu overlaps your transcript.",
    ],
  },
  {
    version: "0.1.67",
    date: "2026-09-02",
    items: [
      "I fixed the `window arranger` after the new update dialog got mixed into its project count. Project windows tile correctly again while utility windows stay put.",
    ],
  },
  {
    version: "0.1.66",
    date: "2026-09-02",
    items: [
      "I fixed `Install Steroids` so one click works again. EZ Coder now grabs the right verified download on macOS and Windows.",
    ],
  },
  {
    version: "0.1.65",
    date: "2026-09-02",
    items: [
      "I gave EZ Coder a built-in research engine. The new `Steroids` tool finds proven patterns in real projects without extra setup, so your code starts from stronger examples.",
      "I added `Claude Fable 5.1` and smarter platform detection. EZ Coder now understands more of the tools already installed on your machine and picks from the latest model lineup.",
      "Questions are cleaner and easier to change. The new `one-row answers` keep choices compact while letting you revise them before moving on.",
      "Background windows finally know when to chill. I pause decorative motion while they are unfocused, cutting wasted battery and graphics work without changing your active session.",
      "I tightened `workspace protection` so linked paths cannot write beyond your project. Your files stay inside the boundaries you chose.",
    ],
  },
  {
    version: "0.1.64",
    date: "2026-08-26",
    items: [
      "Download local Hugging Face models from a searchable picker with live progress, and send images to GLM models across macOS, Linux, and Windows.",
      "Long transcripts stay pinned while streaming, stale status text clears correctly, and the composer resizes without jumping around.",
      "Autopilot now reviews plan structure, respects whole-reply limits, handles compound verification commands, and recovers from more interrupted runs.",
      "Sandbox socket access is explicit, invisible Unicode is stripped from fetched and MCP content, and vulnerable transitive dependencies were refreshed.",
      "Settings no longer shows the inactive Agent plugins installer.",
    ],
  },
  {
    version: "0.1.63",
    date: "2026-08-17",
    items: [
      "The local sidecar now authenticates every request, and project MCP servers ask for trust before they can run.",
      "GLM-5.3 is ready, with new Bulletproof, Lean, and Durable skills bundled in.",
      "EZ now verifies code after edits, wakes background jobs when they need attention, and tracks review coverage more clearly.",
      "Queued prompts promote smoothly, while meme controls and rendering behave themselves again.",
      "Safer edits and empty-response recovery mean fewer weird dead ends. Tiny miracles, shipped.",
    ],
  },
  {
    version: "0.1.62",
    date: "2026-08-11",
    items: [
      "Code exploration just got serious. EZ Coder now combines `LSP navigation`, multi-language search, and on-demand tool tiers so it can find the right symbol faster without stuffing every tool into every request.",
      "Your specialist agents are built in and ready to delegate. `bee`, `owl`, `auditor`, and `skeptic` now resolve their prompts, models, and tools consistently while Goals and task updates keep working across desktop sessions.",
      "Grok sign-in now supports `subscription OAuth` with a clean API-key fallback, including headless login and safe token refresh when several EZ Coder windows are open.",
      "Long-running work is harder to knock over. Provider timeouts retry safely, streamed gateway failures surface clearly, TPM limits classify correctly, and EZ Coder keeps its extended streaming and non-streaming limits.",
      "The desktop is steadier across the details that matter: persistent tab names, duplicate-title prevention, multi-monitor tiling, shared daemon sessions, task reconciliation, and rotating logs all survive the upgrade.",
      "MCP tools can return images, terminal output follows your active theme, and the new `compliance-guard` skill joins `evidence-led-ui` without changing when either specialist is invoked.",
    ],
  },
  {
    version: "0.1.61",
    date: "2026-08-07",
    items: [
      "Desktop sessions became truly shared without becoming interchangeable. Each window keeps its own conversation and editable tab name while one daemon handles the heavy lifting.",
      "Window controls learned your whole workspace: multi-monitor tiling, duplicate-title prevention, and persistent layouts now keep every active session easy to find.",
      "Goal runs, task reconciliation, MiMo routing, Pixel tooling, and the bundled `evidence-led-ui` workflow now travel together in the EZ Coder release track.",
    ],
  },
];

/**
 * Return the newest changelog bullets, capped across versions while preserving
 * version grouping.
 */
export function recentChangelog(maxItems = 50): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let count = 0;
  for (const entry of CHANGELOG) {
    if (count >= maxItems) break;
    const items = entry.items.slice(0, maxItems - count);
    if (items.length === 0) break;
    entries.push({ ...entry, items });
    count += items.length;
  }
  return entries;
}
