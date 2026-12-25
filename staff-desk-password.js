const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
const form = document.querySelector("form");
const feedback = document.querySelector('[role="status"]');
const password = document.querySelector("#password");
const button = form.querySelector("button");
form.hidden = !/^[A-Za-z0-9_-]{43}$/.test(token);
if (form.hidden) feedback.textContent = "Open the latest setup link from your Staff Desk email.";

form.addEventListener("submit", async event => {
  event.preventDefault();
  const confirm = document.querySelector("#confirm");
  if (confirm.value !== password.value) {
    feedback.textContent = "Passwords don’t match. Enter the same password twice.";
    confirm.focus();
    return;
  }
  button.disabled = true;
  feedback.textContent = "Saving your password…";
  try {
    const response = await fetch("/api/crm/staff-desk?operation=setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, password: password.value })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Password could not be saved.");
    form.reset();
    form.hidden = true;
    feedback.textContent = `Password saved. Sign in to IMAN Staff Desk with employee ID ${result.employeeId}.`;
    document.querySelector("h1").textContent = "You’re ready to sign in";
    document.querySelector("#openDesk").hidden = false;
  } catch (error) {
    feedback.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
