# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **IELTS students in Uzbekistan** (mostly teens and young adults) who get weekly word lists from their teacher or textbook (Cambridge IELTS books) and must actually remember them by the exam. They study on their phone in short sessions, often in Uzbek.
- **Learning centres and teachers** who buy access and hand it to their students, so the lists they assign get learned and reviewed instead of forgotten.

## Product Purpose

Turns the teacher's word list into long-term memory. A student pastes a list ("apple - olma") or photographs a book page; AI adds pronunciation, an English definition and an example sentence; the words are learned through a fixed path of six short games and then come back for review on a spaced schedule (1 → 3 → 7 → 14 → 30 … days) that the student can move. Success: the student opens it daily, finishes the review, and the words stick.

## Positioning

Built around the list the teacher already gave, in Uzbek, not a generic word bank: your own translation stays yours, the whole deck is reviewed together on a suggested date, and a book page photo becomes a study deck in seconds.

## Operating Context

- Phone first, short daily sessions; desktop also used.
- Uzbek UI; words and definitions in English.
- Login + password profile (no email), cloud sync with autosave; guest mode available.
- Hosted on Vercel (static single-file `index.html` + serverless `api/`), Supabase for accounts and data, Gemini for AI enrichment and scanning.

## Capabilities and Constraints

- Add words: paste a list, or scan a book page (auto-pick or only marked words).
- Learn path: 6 games (Flashcards, Matching, Multiple choice, Fill the gap, Typing race, Word rush); free practice adds Sentence builder.
- Deck review with suggested, editable date; browser reminders.
- XP, levels, streak, accuracy, memory-health stats.
- Profile: cloud save, version snapshots, export.
- Technical: single `index.html` with Tailwind CDN and vanilla JS; no build step.

## Brand Commitments

- Name: **IELTS Vocab Arena**.
- The purple lightning mascot stays.
- The game spirit (XP, levels, streak) stays.
- The user also said nothing else is sacred: everything beyond these may be redesigned.

## Evidence on Hand

None yet: no testimonials, student results, customer logos or prices. Do not invent any. Demonstration content (sample decks and words) may be authored and must read as an example.

## Product Principles

1. The teacher's list is the hero: everything starts from words the student was actually given.
2. Remembering, not collecting: the review date matters more than the number of words added.
3. Short and daily beats long and rare.
4. Uzbek first, clear for a 15-year-old.
