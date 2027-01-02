# GDPR assessments

Two short assessments behind the wording on `/privacy` (2027-01-02). Drafts for the data controller's
approval, not legal advice. Facts are checked in the code; what could not be checked is listed at the end.

## 1. Artist Alerts before email confirmation: legitimate interest (Art. 6(1)(f))

**Processing.** When the public form is submitted, we store the email address, the chosen or suggested
artists, when the signup was made, and how many confirmation emails were sent and when. Resend sends the
confirmation email. No alerts are sent before the address is confirmed.

**Purpose test: met.** The interest is to check that the address belongs to the person signing up, to finish
a signup they asked for, and to prevent signups with other people's addresses. It is lawful, specific and
also in the interest of the address owner.

**Necessity test: met.** A link can't be sent without the address, and the chosen artists have to wait
somewhere until the link is used. Consent can't be the basis yet: until the link is used we don't know that
the address owner made the request. Nothing else is asked for (no name or account). The IP address is only
used in server memory, against repeated submissions.

**Balancing test: met.**

| For the person | Safeguard |
| --- | --- |
| Someone else may enter their address | Nothing is activated without the link, and the email says it can be ignored |
| Repeated unwanted emails | At most one email per 24 hours without a request to resend, 3 per address per day, 30 per hour in total |
| Storage without having asked for it | Deleted automatically after 7 days (`sweepArtistAlertsRetention`) |
| Disclosure of who is signed up | The form gives the same answer for every address |
| Expectation | Someone who signs up expects a confirmation email; the form links to the Privacy Policy |

The data is ordinary (an address and a few artist names) and the effect is small and short-lived. The
person can object through Contact, or do nothing and the signup is deleted.

**Conclusion.** The interest is not overridden. Art. 6(1)(f) supports the processing until confirmation.
After it, sending alerts is based on consent (Art. 6(1)(a)).

**Not covered by the page's wording:** artists picked on the public form for an address that is already
confirmed also wait up to 7 days for the subscriber to add them. The same reasoning applies.

Reassess if the 7 days, the email limits, the data collected or the use before confirmation changes.

## 2. Artists: information under Art. 14

**Processing.** Artist names come from public event listings, with genre from Discogs, public YouTube videos
and SoundCloud links found via Discogs, published in venues' lineups or added by us. Visitors can also suggest an artist (name and optional Spotify or
SoundCloud link).

**Exemption considered: Art. 14(5)(b), disproportionate effort.** It is to be read narrowly, and cost alone
is not enough (Datatilsynet, Statens Serum Institut decision, 2023). Here:

- we hold no email address or other contact details for artists, so informing each one would mean collecting
  more personal data about everyone listed;
- new names arrive automatically several times a day from many sources;
- the data is limited to professional, already published information, used for the same purpose it was
  published for: telling people about the event.

Against: some artists have a public profile link through which they could be reached, and an artist may not
know that the site exists.

**Conclusion.** The exemption can reasonably be relied on, provided that the information is public. `/privacy`
gives the purpose, legal basis, sources, types of data, storage criteria, recipients and rights, and offers
removal, correction and objection. This is a judgement, not a certainty. An artist who contacts us gets the
information directly.

**Art. 14(5)(a)** (the person already has the information) can't be assumed for artists in general.

## Not verified

- Vercel: how long it keeps IP addresses and its own security logs, and whether Observability Plus is on
  (runtime logs: 1 day on Pro, 30 days with it, per Vercel's documentation).
- Vercel Web Analytics: the documentation guarantees 12 months on Pro (24 with the Plus add-on), but that is
  a minimum. No final deletion date was found.
- Resend: its pricing page lists 30 days' retention on the Free, Pro and Scale plans. Our plan is unconfirmed.
- Simply.com: how long its backups keep messages deleted from the inbox.
- That messages in the inbox are in fact deleted after 6 months. This is a manual routine, not code.
- Supabase: international transfers, being clarified separately.

Vercel's and Resend's documentation and the Datatilsynet decision were read as search excerpts, not in full.
