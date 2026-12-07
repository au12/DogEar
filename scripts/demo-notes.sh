#!/bin/sh
# Writes the demo library used for the README screenshots into $1 (a notes folder).
# The fence plan picture is any PNG you copy to alex/_resources/fence-plan.png.
set -eu
N="$1"
A="$N/alex"; S="$N/sam"
mkdir -p "$A/Work/Customer visits" "$A/Home projects" "$A/Household" "$A/Reading" "$A/Recipes" "$A/Photography" "$A/_resources" "$S/Garden"

cat > "$A/Work/Quote checklist.md" <<'MD'
Before a quote goes out, every time. #work

- [x] Confirm voltage, phase and enclosure rating
- [x] Check stock and lead times with the warehouse
- [ ] Pull the last three quotes for this customer
- [ ] Note any substitutions and why
- [ ] Attach cut sheets

See also [[VFD sizing notes]] and the [[Plant walkthrough - Line 3]].
MD

cat > "$A/Work/VFD sizing notes.md" <<'MD'
Size by **output current**, not horsepower. Constant-torque loads (conveyors, mixers) need heavy-duty ratings; fans and pumps are variable torque and can use normal duty.

| Motor | FLA | Drive (ND) | Drive (HD) |
| --- | --- | --- | --- |
| 10 hp, 460 V | 14 A | 15 hp | 20 hp |
| 25 hp, 460 V | 34 A | 30 hp | 40 hp |
| 50 hp, 460 V | 65 A | 60 hp | 75 hp |

- Add a line reactor when the supply transformer is more than 10× the drive's kVA.
- Long motor leads (over 150 ft): output filter or `dV/dt` reactor.

#work #drives
MD

cat > "$A/Work/Customer visits/Plant walkthrough - Line 3.md" <<'MD'
Met with maintenance. They want to replace the starters on the palletizer conveyors with drives.

## What we saw
- Six NEMA size 2 starters, one overload tripping weekly
- Panel is crowded; a 24" extension would fit on the left
- Air prep on the wrapper is leaking at the regulator

## Next steps
- [ ] Quote six drives (see [[VFD sizing notes]])
- [ ] Bring a filter-regulator sample
- [x] Send pictures to the panel shop

#work #customer
MD

cat > "$A/Home projects/Fence replacement.md" <<'MD'
About 350 ft along the back. The yard drops roughly 8 ft corner to corner, so the panels step down.

![Plan](../_resources/fence-plan.png)

## Shopping list
- [x] Post-hole digger rental (Saturday)
- [x] 4×4 posts, pressure treated, 46 of them
- [ ] Concrete, 80 lb bags, about 90
- [ ] Gate hardware, two sets

## Options
| | Chain link | Wood privacy |
| --- | --- | --- |
| Cost | Lower | About 2× |
| Privacy | Needs a screen | Built in |
| Upkeep | Very little | Stain every few years |

Plant arborvitae along the uphill side either way. #home
MD

cat > "$A/Home projects/Generator hookup.md" <<'MD'
- 50 A inlet on the outside wall, interlock kit in the main panel
- Gas: quick-connect behind a locking box
- Test under load once a quarter

#home
MD

cat > "$A/Household/Groceries.md" <<'MD'
- [ ] Coffee beans
- [ ] Eggs
- [x] Milk
- [ ] Lemons
- [ ] Parmesan
- [ ] Bread
MD

cat > "$A/Household/Weekend plans.md" <<'MD'
**Saturday**
- Farmers market, early
- Fence: dig the first ten post holes

**Sunday**
- Lunch with Sam's parents
- Make the [[Sunday sauce]]
MD

cat > "$A/Household/Gift ideas.md" <<'MD'
For birthdays and the holidays. Keep this one to ourselves.

- Mom: a good bread knife
- Dad: the weather station he keeps mentioning
- Sam's sister: pottery class
MD

cat > "$A/Recipes/Sunday sauce.md" <<'MD'
---
title: Sunday sauce
created: 2024-03-02 18:11:00Z
tags:
  - recipes
  - italian
---
Brown the sausage and short ribs hard, then the onion and garlic in the same pot. Tomato paste until it darkens, a splash of wine, then two cans of whole tomatoes crushed by hand.

Low heat, lid ajar, three hours. Taste for salt at the end.
MD

cat > "$A/Reading/Books to read.md" <<'MD'
- [x] *The Design of Everyday Things*
- [ ] *Shop Class as Soulcraft*
- [ ] *The Soul of a New Machine*
- [ ] *How Buildings Learn*

#reading
MD

cat > "$A/Ideas.md" <<'MD'
Quick thoughts, sorted later.

- A shared packing list for trips
- Label the breakers properly this winter
MD

cat > "$S/Garden/Spring planting.md" <<'MD'
- [ ] Tomatoes: start indoors early March
- [ ] Peppers next to them
- [ ] Basil after the last frost
MD

cat > "$A/Photography/Diffraction limit.md" <<'MD'
$$ DLA = { 47 \over C_f  \sqrt{Mp} } $$
---
DLA = Diffraction Limited Aperture
Cf = 35mm Crop Factor ( APS-C = 1.6 )
Mp = Megapixels

---

Ex: Canon R6 - 20.1 MP - 1x Crop Factor
$$ { 47 \over 1 \sqrt{20.1} } = 10.48 $$
Actual DLA of R6 = f / 10.6

---

Ex: Canon EOS M6 Mark II - 32.5 MP - 1.6x Crop Factor
$$ { 47 \over 1.6 \sqrt{32.5} } = 5.15 $$
Actual DLA of M6II = f / 5.2

---

Ex: Fujifilm GFX 100S - 102 MP - 0.79x Crop Factor
$$ { 47 \over 0.79 \sqrt{102} } = 5.89 $$
Actual DLA of GFX 100S = f / ?
MD

# Spread the dates out so the lists look lived in (GNU touch, or BSD touch on a Mac).
age() {
  touch -d "$1" "$2" 2>/dev/null && return
  n="${1%% *}"
  case "$1" in
    *minute*) shift_by="-v-${n}M" ;;
    *hour*) shift_by="-v-${n}H" ;;
    *) shift_by="-v-${n}d" ;;
  esac
  touch -t "$(date "$shift_by" +%Y%m%d%H%M.%S)" "$2"
}
age "40 minutes ago" "$A/Photography/Diffraction limit.md"
age "3 hours ago" "$A/Household/Groceries.md"
age "5 hours ago" "$A/Household/Weekend plans.md"
age "1 day ago" "$A/Work/Quote checklist.md"
age "2 days ago" "$A/Work/Customer visits/Plant walkthrough - Line 3.md"
age "3 days ago" "$A/Home projects/Fence replacement.md"
age "4 days ago" "$A/Ideas.md"
age "6 days ago" "$A/Work/VFD sizing notes.md"
age "9 days ago" "$A/Home projects/Generator hookup.md"
age "12 days ago" "$A/Recipes/Sunday sauce.md"
age "16 days ago" "$A/Household/Gift ideas.md"
age "24 days ago" "$A/Reading/Books to read.md"
age "8 days ago" "$S/Garden/Spring planting.md"
