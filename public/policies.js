const policies = {
  "/terms": {
    title: "Terms of Use",
    html: `<p><strong>Effective date:</strong> 24 December 2026</p><h2>Acceptance</h2><p>By using Noor Chat, you agree to these Terms of Use. Discontinue use if you do not agree.</p><h2>Acceptable use</h2><p>Do not harass, impersonate, scam, spam, distribute malicious software, or attempt unauthorized account access.</p><h2>Privacy notice</h2><p>Messages are stored on the server and are not end-to-end encrypted. Authorized administrators may access conversations for moderation and security.</p><h2>Moderation</h2><p>Administrators may review, delete content, issue warnings, suspend accounts, permanently ban accounts, and send notices.</p><h2>Availability</h2><p>We aim for reliable service but cannot guarantee uninterrupted availability.</p><h2>Contact</h2><p><a href="/support">Noor Chat Support</a> · <a href="mailto:abdulnuur2207@gmail.com">abdulnuur2207@gmail.com</a></p>`,
  },
  "/privacy": {
    title: "Privacy Policy",
    html: `<p><strong>Effective date:</strong> 24 December 2026</p><h2>Information collected</h2><p>Nicknames, usernames, profile and group photos, group memberships, salted password hashes, unique IDs, authentication tokens, recovery requests and email addresses supplied for account recovery, messages, account timestamps, last-seen timestamps and technical security information.</p><h2>Messages and groups</h2><p>Noor Chat stores text, image, voice and video messages in PostgreSQL and does not provide end-to-end encryption. Authorized administrators can access stored conversations and media. Group names, photos and member counts are visible to signed-in users to support group discovery; signed-in users can join groups found by name.</p><h2>Recovery requests</h2><p>Recovery email addresses are used to review account recovery requests. They are not currently verified or used for automatic delivery. Administrators are instructed to independently verify identity before issuing a one-time reset code.</p><h2>Retention and security</h2><p>Data may remain stored as needed for operation, safety and legal obligations. Reasonable technical measures are used, but no online service guarantees absolute security.</p><h2>Children</h2><p>The platform is not intended for children below the applicable minimum age.</p><h2>Contact</h2><p><a href="/support">Privacy requests</a> · <a href="mailto:abdulnuur2207@gmail.com">abdulnuur2207@gmail.com</a></p>`,
  },
  "/guidelines": {
    title: "Community Guidelines",
    html: `<p>Respect others. Harassment, threats, impersonation, spam, fraud, phishing, malware, privacy violations and suspicious links are prohibited.</p><h2>Reporting</h2><p>Use the report button in a chat. Administrators can review reports, respond to reporters, remove content and restrict or ban accounts.</p><h2>Commitment</h2><p>Noor Chat – Connect. Communicate privately. Respect.</p>`,
  },
  "/support": {
    title: "Contact & Support",
    html: `<p>Questions, technical problems, safety reports and privacy requests are handled by Noor Chat Support.</p><h2>Support categories</h2><ul><li>Account and chat link problems</li><li>Messages not sending</li><li>Installation problems</li><li>Harassment, spam and impersonation</li><li>Privacy or account deletion requests</li></ul><h2>Contact</h2><p><a href="mailto:abdulnuur2207@gmail.com">abdulnuur2207@gmail.com</a></p><p>Include your user ID and a clear description. Never send a password or authentication token.</p><p>Platform: <a href="https://noor-chat-80n1.onrender.com">noor-chat-80n1.onrender.com</a></p>`,
  },
};

const policy = policies[location.pathname] || policies["/terms"];
document.title = `Noor Chat · ${policy.title}`;
document.querySelector("#policy-content").innerHTML =
  `<p class="eyebrow">NOOR CHAT</p><h1>${policy.title}</h1>${policy.html}`;
