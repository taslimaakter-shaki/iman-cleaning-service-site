const token = location.hash.slice(1);
history.replaceState(null, "", location.pathname);
const form = document.querySelector("form");
const status = document.querySelector('[role="status"]');
const password = document.querySelector("#password");
const button = form.querySelector("button");
form.hidden = !/^[A-Za-z0-9_-]{43}$/.test(token);
if (form.hidden) status.textContent = "Open the latest setup link from your Staff Desk email.";

form.addEventListener("submit", async event => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = "Saving your password…";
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
    status.textContent = `Password saved. Open IMAN Staff Desk and sign in with Employee ID ${result.employeeId}.`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
