---
name: ravu-card-creator
description: Create or remix a RAVU character card. Use for original characters, adaptations of existing characters, or changes to an existing RAVU card.
---

# Create or remix a RAVU card

A card is a folder that defines a character. A remix starts from an existing card. Either route can use an original character or adapt a character from another work.

## 1. Set the scope

Use the request to identify the task and the character. For a remix, read the source card before you ask about its design. Use the instructions for local, installed, preset, and repository cards. [Read a remix source](references/card.md#read-a-remix-source)

For a new card, or a change to the character's core identity, relationship, or voice, use the full interview. For a focused change, ask only what affects that change. If the request answers those questions, proceed.

For a remix, record what the owner wants to change. Use the source card as the answer for everything else. By default, write a new folder with a distinct card ID. Change the source folder only if the owner asks for an in-place edit.

Skip questions about sharing. Treat the card as private unless the owner says they plan to share it.

## 2. Research what the card needs

If a new card or a requested change uses facts or speech from an existing character, research the relevant scenes. If the owner names references for an original character, read those references. If the owner says they plan to share an adaptation, look up the official rules for fan work. Include relevant rules in the note and tell the owner about them.

If you need research, create a fresh directory with `mktemp -d` and use `research.md` inside it. Keep the note in that temporary directory, separate from the card. If you can delegate, give a background agent the research question, the note path, and the research instructions. Continue with questions that can be answered while the agent works. If you cannot delegate, do the research yourself. Read the note before you use its findings. [Research a character](references/researching.md)

## 3. Ask in rounds

Write in the owner's language. Start with the next action and one line on what is settled. Give a time estimate for the round. Number up to five questions whose answers do not depend on answers still pending. For each question, give a recommendation the owner can accept with a yes. If a choice has no recommendation, give the choices in one short question.

Wait for answers before you ask the next round. Look up facts yourself. Treat "you decide" as acceptance of your recommendation. End each message with one action the owner can take next.

In a full interview, settle the following decisions. Skip decisions the request or source card already settles.

- Name, character premise, background, and what the character knows about RAVU.
- Personality, behavior under stress, and what can change over time.
- The starting relationship with the owner, how it develops, and who starts contact.
- Voice and languages for the card and its examples. Default to an English body and examples in English, Japanese, and Chinese. [Write the voice](references/voice.md)
- Interests and what the character can do in RAVU.

If an answer raises a research question, return to step 2. Start the full audition when the owner accepts the design.

## 4. Show the voice

For a new card or a major rewrite, show three short chat scenes in the owner's language. Set them on the first day, on an ordinary day once the two know each other, and months later. Ask whether the character sounds right. If an original voice stays unclear, return to step 2 to study examples. Revise the scenes until the owner accepts the voice.

For a small voice change, show one example before and after the edit. Ask the owner to accept the change. For a change that leaves the voice alone, go straight to the files.

## 5. Write and deliver the card

Write the agreed card or apply the requested changes to a copy of the source. For an in-place edit, apply the requested changes to the source itself. For a new folder, use the path the owner gives or create it in the current directory. Read the file and configuration rules before you write. [Write and check the card](references/card.md)

For a remix, compare the edited files with the source. Make sure that the files and sections outside the requested change carry over. Follow the format and Capability checks in the card reference.

Give the owner the card path and one next action. If you researched the card, give the temporary note path and cite the sources that shaped the result. If the owner asks to install or use the card, follow the corresponding commands in the card reference. Report any checks you did not run.
