# Virality

Virality turns long livestreams and VODs into ready-to-post short clips across isolated client workflows and multi-seat agency collaboration. For what each deployment allows, see [Business rules](docs/business-rules.md).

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
An **Account** capacity slot. The **Account Owner** uses one slot without an `account_seats` row. A non-owner seat has an invited, active, or suspended state. Invited and active non-owner seats count against capacity.
_Avoid_: License, user slot

**Member**:
A teammate who accepts a Supabase Auth invitation and signs in with their own **Identity**. An active **Member** can use the shared workspace workflow but cannot administer the **Account**.
_Avoid_: Editor, reviewer, sub-user, collaborator

**Actor**:
The single resolved role (**Account Owner** or **Member**) bound to an **Identity** behind an authenticated **Session** for one **Account**.
_Avoid_: Principal, session user

**Workspace**:
An isolated creator or client setup within an **Account** containing brand styling, Configure presets, social destinations, sources, projects, and clips.
_Avoid_: Client account, team, folder, channel
