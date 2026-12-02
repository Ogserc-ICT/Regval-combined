# SPEC: OGSERC registration workflow, end to end

GOAL:    New staff see one filing go from receipt to certificate and know which role does each step, and that the app enforces the order.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps. On-screen titles, music bed and UI sounds; no voice.
TIME:    ~133 s = ~3990 frames.

SOURCE:  docs/WORKFLOW-AND-ROLES.html (1 Dec 2026), docs/SPEC.md, the app's own components (sidebar, header, badges, labels).
         Example filing is illustrative: "Example Power Ltd", REG-01D, category D (generation 1 MW to below 10 MW),
         4.5 MW, Abeokuta South, fee ₦300,000 (Schedule 3), received 07-Dec-2026 17:20 by Email → deemed receipt 08-Dec-2026.
         ACK OGSERC/ACK/2026/00042, PAY OGSERC/PAY/2026/00031, REG OGSERC/REG/2026/D-GEN/0001: illustrative numbers in the real formats.
         Staff appear as "Officer A–F", never real names.

LOOK:    The app's dark theme tokens exactly: bg #0b0f17, bg-subtle #0f1520, surface #131a27, surface-2 #19212f, border #253046,
         text #e6ebf4, muted #9aa6bd, faint #6c7891, accent #34c38f, info #5aa9ff, warn #f5b84a, danger #f2667a.
         Inter (Geist substitute). UI drawn at 1280 x 720 logical px, zoom 1.5 → 14 px UI text = 21 px on screen.
         Role cards: a full-frame flood in the role's colour, ink #0b0f17; role name Inter 900 132 px, -2% tracking;
         stage line 34 px 600; task line 44 px 500.
         Role colours: Admin #9aa6bd, Registration officer #5aa9ff, Finance officer #f5b84a, Reviewing supervisor #b39dfa,
         Evaluating officer #3fc1c9, Approving officer #34c38f.
         Captions: solid surface card #131a27, 1 px #33415c, radius 16; role line 26 px 700 in role colour; step 40 px 700; bottom-left in title-safe.
         Intro and end card on the app's light ground #f5f7fb, where the wordmark (dark green on light) belongs.
OBJECTS: the paper REG-01D form; the app shell (sidebar groups Overview / Registration / Records / Admin, header with
         Today · Africa/Lagos, bell, user name and roles); status badges in their real tones; CERT-01 certificate.
MOTION:  enter expo.out 0.5–0.7 s; camera power2.inOut 0.9 s; exits power3.in 0.3 s; cursor power3.inOut 0.5–0.7 s;
         typing = clip reveal, steps(n), ~0.04 s a character; role card wipes off with clip-path in 0.55 s power3.inOut.
SHOTS:   intro 0–8 · admin 8–18 · receive 18–44 · finance 44–62 · assign 62–74 · evaluate 74–94 · decide 94–108 ·
         issue 108–124 · outro 124–133. Each stage opens on its role card, then the app; one push-in per step.
BANNED:  dark void with floating cards; glow, particles; glass cards; everything fading up; click rings; titles drifting
         after landing; three cards in a row; logo docked in a corner; real staff names.
QA:      0 (form + title readable), 9 (admin card), 30 (receipt fields), 36 (ACK), 54 (Confirmed), 58 (status flip),
         86 (Mark complete), 100 (REG number), 113 (certificate), 129 (end card).
