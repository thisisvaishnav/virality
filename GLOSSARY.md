# Virality

Virality turns long-form videos into ready-to-approve short clips across isolated client workflows and multi-seat agency collaboration.

## Language

**Account**:
The top-level billing and ownership tenant that holds a subscription **Plan**, **Processing Minutes**, **Workspaces**, and **Seats**.
_Avoid_: Organization, company, user (when referring to the tenant)

**Account Owner**:
The person who created an **Account** and controls subscription billing, **Seat** administration, and **Plan** changes.
_Avoid_: Admin, superuser, primary user

**Seat**:
A billable capacity slot on an **Account** occupied by either the **Account Owner** or a **Member** in an invited, active, or suspended state.
_Avoid_: License, user slot

**Member**:
An authenticated teammate who occupies a **Seat** on an **Account** via a single-use invite, signing in with their own credentials without granular role tiers.
_Avoid_: Editor, reviewer, sub-user, collaborator

**Actor**:
The single resolved identity behind an authenticated **Session**, representing either an **Account Owner** or a **Member** acting on one **Account**.
_Avoid_: Principal, session user

**Workspace**:
An isolated creator or client setup within an **Account** containing brand styling, Configure presets, social destinations, sources, projects, and clips.
_Avoid_: Client account, team, folder, channel
