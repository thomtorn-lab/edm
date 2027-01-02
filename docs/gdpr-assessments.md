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

**Artists picked for an address that is already confirmed.** The form can't say that the address is signed up,
so the picks are stored as not followed, and the subscriber gets a link to add them. They trigger no alerts and
are deleted after 7 days if not added. The same tests are met: storing them is necessary so that only the owner of
the address can change its alerts, and existing follows aren't affected. Once the subscriber adds them, they
are covered by the consent.

**The 7 days apply to our own database.** Resend keeps the emails it has sent separately (30 days on Free, Pro
and Scale, per its pricing page), and its GDPR page says a single sent email can't be deleted sooner as routine.

Reassess if the 7 days, the email limits, the data collected or the use before confirmation changes.

## 2. Artists: information under Art. 14

**Processing.** Artist names come from public event listings, with genre from Discogs, public YouTube videos
and SoundCloud links found via Discogs, published in venues' lineups or added by us. Visitors can also suggest
an artist (name and optional Spotify or SoundCloud link).

**Starting point.** Artists must be informed. Art. 14(5)(b), disproportionate effort, is an exception that is
read narrowly, and cost alone is not enough (Datatilsynet, Statens Serum Institut decision, 2023). It does not
apply to all artists automatically, so they are assessed in groups.

### Proportionality

| Factor | Assessment |
| --- | --- |
| Who we are | A non-commercial hobby project run by one person. Limited means count, but don't decide the matter alone |
| The data | Stage names, events, genre and links to public profiles: already public, and about the artist's professional work. Stage names can still identify a person, and some are real names |
| The use | Telling people about the artist's own public events, in line with why the information was published. No assessment of the artist as a person |
| Number of artists | The public artist list held 1,000 names on 2027-01-02, 373 of them with upcoming events. New names arrive with the scheduled syncs |
| Contact details | Not collected systematically. The artist tables have no field for email or phone |
| Effort against benefit | We would have to find, match and store contact details for each person, with a risk of writing to the wrong one. That means processing more personal data than today, to tell people about a limited use of public data |
| Effect of not being told | Low, but real: an artist may not know the site exists, or may object to a video or link chosen for them |
| Safeguards | Full information on `/privacy`, linked from every page. Objection, correction and erasure through Contact, with a reply within one month. Videos and SoundCloud links can be blocked for an artist or profile |

### Result by group

1. **We already have contact details**, for example because the artist or their representative has written to
   us. The exception is **not** relied on. The artist is informed individually by being referred to `/privacy`
   when we are in contact. The contact form links to it, and a reply to an artist who wrote by email should too.
2. **We only have a public profile link** (SoundCloud or Spotify). This is not a contact detail as such, but it
   can be a way to reach someone. The exception is **not assumed**: it depends on whether the profile offers a
   usable way to make contact and whether it is certain to be the right person. If both are clear and the effort is
   small, the artist should be informed. How many artists this concerns has not been counted.
3. **We have neither.** Informing each artist would require finding and storing contact details for that purpose
   alone. On the factors above, that effort is disproportionate, and the exception is relied on, with the
   information published on `/privacy` as the safeguard Art. 14(5)(b) requires.

An artist who moves from group 3 to group 1 or 2 is assessed again. An objection or a request for erasure is always
handled individually, whatever the group.

**Not done because of this assessment:** no mass mailing and no systematic search for contact details.

**Art. 14(5)(a)** (the person already has the information) can't be assumed for artists in general.

Reassess if the site becomes commercial, if contact details are collected, or if artist data is used for anything
other than the event guide and Artist Alerts.

## Not verified

- Vercel hosting: how long it keeps IP addresses and its own security logs, and whether Observability Plus is on
  (runtime logs: 1 day on Pro, 30 days with it, per Vercel's documentation).
- Vercel Web Analytics, three separate periods: (1) the visitor hash is discarded after 24 hours; (2) reports are
  available for at least 12 months on Pro (24 with the Plus add-on); (3) when the underlying statistics are finally
  deleted is **not known**. Period 2 does not document period 3.
- Resend: which plan we are on. The 30 days apply to Free, Pro and Scale; Enterprise is agreed separately. Resend
  also states 7 days for its backups.
- Supabase: how long its backups keep rows deleted from the database, and international transfers (being
  clarified separately).
- Simply.com: how long its backups keep messages deleted from the inbox.
- That messages in the inbox are in fact deleted after 6 months. This is a manual routine, not code.

Vercel's and Resend's documentation and the Datatilsynet decision were read as search excerpts, not in full.
