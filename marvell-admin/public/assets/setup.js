(() => {
  "use strict";
  const form = document.getElementById("keys");
  const overall = document.getElementById("overall");
  const button = form.querySelector("button");
  // The one-time code sits after the #, so it never reaches a server log.
  const token = new URLSearchParams(location.hash.slice(1)).get("k") || "";
  history.replaceState(null, "", location.pathname);

  const reasons = {
    supabase: {
      empty: "Not connected yet.",
      public_key: "That is the publishable key. Use the one under Secret keys.",
      shape: "That does not look like a Supabase secret key. It starts with sb_secret_",
      refused: "Supabase refused this key. Copy it again from the Marvell project.",
      unreachable: "Supabase did not answer. Wait a moment and try again."
    },
    brevo: {
      empty: "Not connected yet.",
      smtp_key: "That is the SMTP key. Use the one on the API keys tab.",
      shape: "That does not look like a Brevo API key. It starts with xkeysib-",
      refused: "Brevo refused this key. Generate a new one and paste it again.",
      ip_blocked: "The key is right, but Brevo is blocking new addresses. In Brevo, open Security, then Authorised IPs, and turn off the block for API keys. Then save again.",
      unreachable: "Brevo did not answer. Wait a moment and try again."
    }
  };

  function say(node, text, tone) {
    node.hidden = !text;
    node.textContent = text;
    node.className = "result" + (tone ? " is-" + tone : "");
  }
  function show(name, state) {
    const panel = form.querySelector(`[data-key="${name}"]`);
    const line = panel.querySelector(".result");
    panel.classList.toggle("is-done", state.ok);
    if (state.ok) {
      const input = panel.querySelector("input");
      input.value = "";
      const notes = [];
      if (state.missing_senders?.length) notes.push("Brevo still has to verify " + state.missing_senders.join(" and ") + ".");
      if (state.list === null) notes.push("The newsletter list was not found.");
      say(line, ["Connected.", ...notes].join(" "), notes.length ? "" : "ok");
    } else say(line, reasons[name][state.code] || "Please try again.", state.code === "empty" ? "" : "bad");
  }

  if (!token) {
    button.disabled = true;
    say(overall, "Open this page from the private link you were sent.", "bad");
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    if (!data.supabase_key.trim() && !data.brevo_key.trim()) {
      say(overall, "Paste at least one key first.", "bad");
      return;
    }
    button.disabled = true;
    button.textContent = "Checking";
    say(overall, "");
    try {
      const response = await fetch("/api/setup", {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, ...data })
      });
      const result = await response.json();
      if (!result.ok) {
        say(overall, result.code === "rate_limited" ? "Too many tries. Wait a minute." : result.message || "Please try again.", "bad");
      } else {
        show("supabase", result.supabase);
        show("brevo", result.brevo);
        if (result.done) {
          button.hidden = true;
          say(overall, "All done. You can close this page and go back to the chat.", "ok");
          return;
        }
      }
    } catch {
      say(overall, "The connection dropped. Nothing was lost, so try again.", "bad");
    }
    button.disabled = false;
    button.textContent = "Check and save";
  });
})();
