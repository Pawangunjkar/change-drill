# Change Drill

Shows what an AI edit really changed in your web app.

You ask for a new button, and the AI also "cleans up" your login check. The app still looks fine, because you are logged in. Change Drill records your app before the edit and compares it afterwards.

![A report that says a private page now opens without a login](report.png)

## Try it in two minutes

You need [Node.js](https://nodejs.org) 22.13 or newer. There are no packages to install.

```
git clone https://github.com/Pawangunjkar/change-drill
cd change-drill
```

The practice app is a tiny invoice service. It has a version with mistakes and a version without them. Never put it on the internet.

1. In one terminal, start the correct version: `node practice-app/app.mjs --fixed`
2. In a second terminal, start the drill: `node change-drill.mjs`. Your browser opens.
3. Choose **Fill in the practice app values**, then **Record the app now**.
4. Stop the practice app and start the version with mistakes: `node practice-app/app.mjs`
5. In the browser, choose **2. After the change**, then **Compare with the recording**.

You should see four problems. A private invoice now opens without a login, and a customer can open the admin page.

## Use it on your own app

Run it from your project folder:

```
npx github:Pawangunjkar/change-drill
```

Use a test copy with made-up data, and start it with the same data both times.

## What it catches

- Pages that open without a login, or for a customer who was refused before
- Pages that stopped working
- Data that is gone, or has a new type or value
- New fields that look like secrets, such as a password hash
- Weaker cookies, cache rules and security headers

It asks for each page twice while recording. Values that move by themselves, such as a time, are left out. Changes that you asked for are listed too.

You get a report in plain English and a fix request to paste into your AI tool.

## Run it after every edit

Save your settings in a file:

```json
{
  "base": "http://localhost:3000",
  "name": "my app",
  "headers": "env:TEST_LOGIN",
  "requests": ["/api/me", "/api/invoices", "/api/admin/customers"]
}
```

`env:TEST_LOGIN` reads the login from an environment variable, for example `Cookie: session=...`.

```
npx github:Pawangunjkar/change-drill record settings.json
npx github:Pawangunjkar/change-drill compare settings.json
```

The exit code is 1 when there is something to fix, so a script or an AI agent can stop there.

## What it does not do

- It checks only the pages you list, for one test customer. It does not click through your app.
- It cannot prove that an app is safe. It shows what is different from before.
- It sends nothing to me or anyone else. It talks only to the address you enter, and refuses other computers until you type their name.
- Recordings are saved in `launch-drills-results` and hold answers from your test app. Your login is not saved. Add the folder to `.gitignore`.

## The other four drills

Change Drill is free. It is one of the [Launch Drills](https://payhip.com/b/mxezt), a paid set that also checks whether:

- one customer can see another customer's data
- someone can get your product without paying
- a stranger can run up your AI bill
- your pages still work with thousands of customers

You can read a [full sample report](https://payhip.com/pgdevtools/sample-report) first.

## Good to know

I built this with the help of AI tools. The tests pass on Windows and Linux. The Mac test has not finished yet. To run them yourself: `npm test`

This repository is generated from the source of the full set, so please open an issue instead of a pull request.

MIT licence.
