# AK Software POS Company Control Center

This is the separate owner-only web portal at `/company/`.

- Authentication: verified Google account `painglin102@gmail.com` only.
- Tenant data is not read directly by the portal; administrative operations use owner-checked Firebase callable functions.
- Shop owners use one approved Google account and may sign in on multiple devices. A second owner Gmail is optional.
- Approved staff may use the same staff Gmail on two devices; roles and tenant boundaries remain enforced by the POS membership rules.
- Monthly package: 30,000 MMK for 30 days; 5-day trial; owner records externally verified receipts manually.
- APK release links are recorded as drafts and require the owner to publish them after verifying the file and URL.

Cloud Functions must be deployed before callable-backed portal operations are available. Do not deploy production resources or publish a public APK release without Platform Owner approval.
