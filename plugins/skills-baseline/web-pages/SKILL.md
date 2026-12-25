---
name: web-pages
description: Read the text of a web page, including a page that JavaScript builds after it loads.
---

Read a page over HTTP first. This prints its readable text and starts no browser:

    agent-browser read <url>

If that gives only a title, a menu or scripts, the page builds its text with JavaScript. Open it in the browser and read what it rendered:

    agent-browser open <url>
    agent-browser read
    agent-browser close

This works with or without a display. On a long page, `agent-browser read --outline` lists the headings and `agent-browser read --filter <text>` prints only the matching sections. `agent-browser skills get core` explains clicking, filling forms and waiting for content.

If `agent-browser` is not installed, install it once:

    npm install -g agent-browser && agent-browser install --with-deps
