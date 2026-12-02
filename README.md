Jobs Classic

A Chrome extension that brings back the classic LinkedIn Jobs search: a keyword box, a location box, real filters, the results list on the left and the full job posting on the right.

LinkedIn has retired its classic job search and now sends linkedin.com/jobs/search/ to its new AI-powered search. Jobs Classic rebuilds the old layout and fills it with LinkedIn's own job listings.

Unofficial project. Not affiliated with or endorsed by LinkedIn. LinkedIn's terms restrict third-party tools that modify or scrape its site, so use this at your own risk.

Features
Classic two-pane layout: results on the left, full job description on the right.
Filters: date posted, experience level, job type, remote / hybrid / on-site, distance and Easy Apply.
Exact locations: pick a place from the suggestions as you type, so "Zurich" can't turn into Zurich, Ontario. Radius options run from "exact location" up to 160 km.
Real "Most recent" sort: LinkedIn's public search no longer sorts by date, so the extension sorts by date itself and shows the newest jobs first.
Automatic redirect: searches from LinkedIn's new results page open in Jobs Classic with the same keywords and location. This can be switched off in the settings.
Hide and track: hide a single job or every job from a company, and see which jobs you've already opened.
Keyboard shortcuts: j / k or the arrow keys move through the list, o opens the selected job on LinkedIn.
Install
Download this repository (green Code button, then Download ZIP) and unzip it. Keep the folder somewhere permanent.
Open chrome://extensions (in Edge: edge://extensions).
Turn on Developer mode (top right).
Click Load unpacked and select the folder that contains manifest.json.
Click the puzzle-piece icon next to the address bar and pin Jobs Classic.

To update: replace the files in the folder, then click the reload arrow on the extension's card in chrome://extensions.

How it works

The extension reads the public job pages that LinkedIn shows to logged-out visitors (/jobs-guest/...). It never reads or uses your LinkedIn login. Applying opens the job on LinkedIn, where you're signed in and can use Easy Apply or save it. Your settings, hidden jobs and viewed jobs stay in your browser's local storage.

Limitations
Features tied to your account (such as "Top job picks for you" and match scores) aren't available. Open the job on LinkedIn to see them.
LinkedIn's public search stops at about 1,000 results per search, and it slows down very fast clicking. The extension waits and retries by itself.
If LinkedIn changes its public job pages, the list may come back empty. The code that reads them is parseCards and parseDetail in classic.js.
