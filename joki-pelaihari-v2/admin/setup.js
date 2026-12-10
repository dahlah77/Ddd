'use strict';
const form = document.getElementById("setupForm");
form.addEventListener("submit", async event => {
  event.preventDefault();
  const button = form.querySelector("button");
  const msg = document.getElementById("msg");
  const password = document.getElementById("password").value;
  if (password !== document.getElementById("confirm").value) {
    msg.textContent = "Konfirmasi kata sandi tidak cocok.";
    return;
  }
  button.disabled = true;
  msg.textContent = "Memproses aktivasi...";
  try {
    const response = await fetch("/api/admin?action=bootstrap", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: document.getElementById("email").value,
        activation_code: document.getElementById("activation").value,
        password
      })
    });
    let data = {};
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(data.error || "Aktivasi gagal");
    document.getElementById("activation").value = "";
    document.getElementById("password").value = "";
    document.getElementById("confirm").value = "";
    msg.textContent = "Akun pemilik berhasil dibuat. Silakan login dan aktifkan TOTP.";
    button.textContent = "Aktivasi Selesai";
  } catch (error) {
    msg.textContent = error.message || "Aktivasi gagal";
    button.disabled = false;
  }
});
