#!/usr/bin/env bash
# Musbook VPS hardening for Debian 12. Run as root (or with sudo)
# AFTER the first successful SSH key login, from that session:
#   sudo bash deploy/hardening.sh
# That does: package updates, ufw (22/80/443 only), unattended
# security upgrades, fail2ban for SSH. It does NOT touch SSH login
# settings.
#
# Only after you have PROVEN key login works in a second, separate
# SSH session (keep the first session open), run:
#   sudo bash deploy/hardening.sh --disable-password-ssh
# That additionally disables password SSH login and root SSH login,
# validates the sshd config, and only then reloads sshd.
set -euo pipefail

DISABLE_PASSWORD_SSH=0
if [[ "${1:-}" == "--disable-password-ssh" ]]; then
  DISABLE_PASSWORD_SSH=1
elif [[ -n "${1:-}" ]]; then
  echo "Unknown argument: $1" >&2
  exit 2
fi

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Run as root or with sudo." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

echo "== Packages =="
apt-get update
apt-get install -y ufw fail2ban unattended-upgrades

echo "== Firewall: SSH, HTTP, HTTPS only =="
# Allow SSH first so enabling ufw cannot lock this session out.
ufw allow 22/tcp comment 'SSH'
ufw allow 80/tcp comment 'HTTP (Caddy / Lets Encrypt)'
ufw allow 443/tcp comment 'HTTPS (Caddy)'
ufw default deny incoming
ufw default allow outgoing
ufw --force enable
ufw status verbose

echo "== Automatic security upgrades =="
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
# Reboot only when an update requires it, at a quiet hour, never
# immediately. Comment these two lines out if you prefer manual.
cat > /etc/apt/apt.conf.d/52musbook-unattended <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
systemctl enable --now unattended-upgrades

echo "== fail2ban: SSH jail =="
cat > /etc/fail2ban/jail.d/musbook-sshd.local <<'EOF'
[sshd]
enabled = true
port = ssh
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban
fail2ban-client status sshd || true

if [[ "$DISABLE_PASSWORD_SSH" -eq 1 ]]; then
  echo "== Disabling password SSH login =="
  # Refuse unless some non-root user actually has an authorized key.
  found_key=0
  for home in /home/*; do
    if [[ -s "$home/.ssh/authorized_keys" ]]; then found_key=1; fi
  done
  if [[ "$found_key" -ne 1 ]]; then
    echo "No ~/.ssh/authorized_keys found for any /home user. Refusing." >&2
    echo "Install your public key, prove key login in a new session, retry." >&2
    exit 1
  fi
  cat > /etc/ssh/sshd_config.d/60-musbook-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
EOF
  # Validate before reloading; a bad config must not kill sshd.
  sshd -t
  systemctl reload ssh || systemctl reload sshd
  echo "Password SSH login disabled. KEEP THIS SESSION OPEN and prove"
  echo "a fresh key login works before closing it."
else
  echo "SSH login settings untouched. After proving key login in a"
  echo "second session, rerun with --disable-password-ssh."
fi

echo "Done."
