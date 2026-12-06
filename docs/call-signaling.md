# SafeNet Phase 13 Call Signaling Contract

Phase 13 implements durable one-to-one Call session state plus an authorized,
ephemeral Socket.IO WebRTC signaling relay. NestJS does not proxy RTP, audio, or
video and does not verify that media packets flowed.

## Socket authentication and transport

Clients authenticate through the existing Socket.IO handshake and automatically
join only their private `user:{userId}` room. Send `call.signal` with exactly one
of these strict payloads:

```json
{
  "callId": "UUID",
  "signalType": "offer",
  "payload": { "type": "offer", "sdp": "bounded SDP" }
}
```

```json
{
  "callId": "UUID",
  "signalType": "answer",
  "payload": { "type": "answer", "sdp": "bounded SDP" }
}
```

```json
{
  "callId": "UUID",
  "signalType": "ice_candidate",
  "payload": {
    "candidate": "bounded candidate",
    "sdpMid": null,
    "sdpMLineIndex": 0,
    "usernameFragment": null
  }
}
```

```json
{
  "callId": "UUID",
  "signalType": "media_state",
  "payload": { "video": false }
}
```

`media_state` tells the peer whether the sender's camera is sending (turned off
by the user, or paused while the app is in the background), so it can show the
avatar instead of a frozen frame. It is accepted only once the Call is
`accepted`.

The backend derives the opposite participant. `targetUserId` is never accepted.
Offers require the current caller, answers require the current callee after the
durable Call has been accepted, and ICE requires a current participant while the
Call is ringing or accepted. Current direct-Conversation, active-Family, and
accepted FamilyMember authorization is rechecked on every signal.

SDP is limited to 16 KiB, ICE candidate text to 2 KiB, and signaling is bounded
to 120 events per socket per rolling technical 60-second window. Unknown fields
and signal types are rejected.

## Privacy and lifecycle boundary

SDP and ICE are relayed only to the opposite participant's private room. They are
not persisted, included in Notifications/FCM/REST Call history, or intentionally
logged. Signaling is rejected after `rejected`, `cancelled`, `missed`, or `ended`,
and after current membership authorization is revoked.

An already established peer-to-peer media path cannot be forcibly terminated by
NestJS. Revocation stops backend signaling; client compliance is required to end
existing peer media.

`accepted` means the callee accepted the invitation. It does not prove media
connectivity. The backend issues TURN credentials (`GET /calls/ice-servers`,
below) but does not run a TURN server; actual voice/video media, CallKit,
Android ConnectionService, and production NAT traversal are not verified by
this backend.

## TURN server (coturn)

Two phones on different networks (for example 4G and home Wi-Fi) often cannot
reach each other directly. A TURN server relays the media then. The backend
only hands out credentials; the TURN server itself is deployed separately.

### Credentials

`GET /calls/ice-servers` returns `{ iceServers, ttlSeconds }` for the caller.

- With `TURN_SECRET` set, each user gets a temporary credential (coturn TURN
  REST API): `username = <expiry unix seconds>:<userId>`, `credential =
  base64(HMAC-SHA1(TURN_SECRET, username))`. The expiry is `ttlSeconds`
  (1 hour) plus a 4-hour grace, so a call is not cut when the client refreshes
  its allocation.
- Without `TURN_SECRET`, the fixed `TURN_USERNAME` / `TURN_CREDENTIAL` are
  used. Prefer the secret: a fixed password ends up in every app install.
- `stun:` URLs are returned without credentials. When `TURN_URLS` has no STUN
  URL, `stun:stun.l.google.com:19302` is added first.
- `turn:` / `turns:` URLs are returned only when a credential exists.

### coturn setup

On a server with a public IP (Ubuntu example):

```bash
sudo apt install coturn
```

`/etc/turnserver.conf`:

```ini
listening-port=3478
# tls-listening-port=5349   # with cert= and pkey= for turns:
realm=safenet.example.com
use-auth-secret
static-auth-secret=<same value as TURN_SECRET>
# Behind NAT (cloud VM): external-ip=<public IP>/<private IP>
min-port=49152
max-port=65535
no-cli
no-multicast-peers
# Do not relay into private networks.
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
```

Set `TURNSERVER_ENABLED=1` in `/etc/default/coturn`, then
`sudo systemctl restart coturn`.

Firewall: open 3478 UDP and TCP, and the relay range 49152–65535 UDP
(5349 TCP too when TLS is enabled).

Backend `.env`:

```env
TURN_URLS=stun:<public IP>:3478,turn:<public IP>:3478?transport=udp,turn:<public IP>:3478?transport=tcp
TURN_SECRET=<same value as static-auth-secret>
```

Generate the secret with `openssl rand -hex 32`. Never commit it.

### Check

1. Call between a phone on 4G and a phone on Wi-Fi.
2. In the WebRTC logs (or `chrome://webrtc-internals` for a browser peer),
   the selected candidate pair has a `relay` candidate when the direct path
   fails.
3. `sudo journalctl -u coturn` shows the allocation for
   `<expiry>:<userId>`; a `401` there means the two secrets differ.

