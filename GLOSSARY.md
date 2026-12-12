# Virality

Virality turns long-form videos into ready-to-approve short clips across isolated client workflows and multi-seat agency collaboration.

## Language

**Account**:
The top-level billing and ownership tenant that holds a subscription **Plan**, **Processing Minutes**, **Workspaces**, and **Seats**, separate from any person's **Identity**.
_Avoid_: Organization, company, user (when referring to the tenant)

**Identity**:
A verified sign-in credential set belonging to one person, used by an **Account Owner** or **Member** to start an authenticated **Session** for at most one **Account**.
_Avoid_: User, profile, login account

**Account Owner**:
The person whose **Identity** created an **Account** and who controls subscription billing, **Seat** administration, and **Plan** changes.
_Avoid_: Admin, superuser, primary user

**Seat**:
A billable capacity slot on an **Account** occupied by either the **Account Owner** or a **Member** in an invited, active, or suspended state.
_Avoid_: License, user slot

**Member**:
An authenticated teammate who occupies a **Seat** on an **Account** via a single-use invite, signing in with their own **Identity** without granular role tiers.
_Avoid_: Editor, reviewer, sub-user, collaborator

**Actor**:
The single resolved role (**Account Owner** or **Member**) bound to an **Identity** behind an authenticated **Session** for one **Account**.
_Avoid_: Principal, session user

**Workspace**:
An isolated creator or client setup within an **Account** containing brand styling, Configure presets, social destinations, sources, projects, and clips.
_Avoid_: Client account, team, folder, channel

**Source Media Object**:
The private video bytes for a source, addressed by an opaque storage key that is
never supplied by the browser. Stored metadata is not evidence that bytes exist.

**Node Media Runtime**:
The FFmpeg-capable adapter boundary used for probing, analysis, and rendering.
The application remains responsible for authorized job state and processing
minutes; a Cloudflare Worker cannot run the native media processes itself.

**Timed Transcript**:
Speech text with source-relative segment timing, derived from captions or a
local speech-to-text model. The renderer shifts cues to clip-relative time
exactly once, after the clip's final trim boundaries have been applied.

**Sentence-Boundary Moment**:
A candidate upload excerpt that starts and ends on available timed sentence
edges and fits the configured duration within 15–60 seconds. A partial cue
is not interpolated to fabricate a usable boundary.
