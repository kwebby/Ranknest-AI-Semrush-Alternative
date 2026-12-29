# Security

## Reporting a problem

Please report it privately, not in an issue or a pull request: open the **Security** tab of this repository on GitHub
and choose [**Report a vulnerability**](https://github.com/kwebby/Ranknest-AI-Semrush-Alternative/security/advisories/new).
Only the maintainers can read it.

Say what someone could do with it, and how to see it happen: the version, the steps, and a small example if you have
one. Leave out real keys and other people's data. You'll get an answer as soon as someone has looked at it, and credit
in the release notes if you'd like that.

Only the newest version gets fixes.

## What the app protects, and what it doesn't

RanknestAI is made for **one person on their own computer**. It has no login.

- It listens on `127.0.0.1` only, and answers only to `localhost`, so other computers can't reach it, and a website
  can't pretend to be it.
- Requests that change something or cost money are refused when another website sends them.
- Pages, links and files from the internet are treated as untrusted. When the app reads an address it found somewhere,
  it refuses your own computer and your local network.
- Your keys are in a plain file in the data folder, readable by your user account. Sign-ins to an AI plan are locked
  with a key that's kept outside the data folder.

These are not problems in the app, because it can't prevent them: other programs that run under your own user account,
people who can use your computer, and a copy that somebody opened to a network with `RANKNEST_LISTEN`,
`RANKNEST_ALLOWED_HOSTS` or a proxy. **Never put it on the internet**, unless something in front of it asks people to
sign in.
