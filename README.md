# LinkedIn Jobs Classic
 
Brings back the classic LinkedIn job search: a keyword box, location, real filters, results on the left and the full job on the right.
 
> **Unofficial project.** It is not affiliated with, endorsed by or supported by LinkedIn. LinkedIn's terms restrict third-party tools that modify or scrape its site, so use it at your own risk.
 
LinkedIn has retired its classic job search, and `linkedin.com/jobs/search/` now sends you to the new AI search. This extension rebuilds the classic layout and fills it with LinkedIn's own job listings, taken from the public pages LinkedIn shows to logged-out visitors. It never reads or uses your login.
 
## Install (Chrome, Edge, Brave, Arc)
 
1. On this page, click the green **Code** button, then **Download ZIP**, and unzip it. Put the unzipped folder somewhere you won't delete it, such as Documents. Chrome loads the extension from this folder every time it starts.
2. In Chrome, type `chrome://extensions` in the address bar and press Enter. In Edge, use `edge://extensions`.
3. Turn on **Developer mode**. It's a switch in the top-right corner (in Edge, it's in the left sidebar).
4. Click **Load unpacked**, the button that appears at the top left.
5. Select the folder that contains `manifest.json` and click **Select Folder**.
6. "LinkedIn Jobs Classic" now appears in the list. To pin it, click the puzzle-piece icon to the right of the address bar, then click the pin next to **LinkedIn Jobs Classic**.
## Use
 
- **Toolbar icon:** click it to open Jobs Classic in a new tab.
- **Automatic:** when you search on LinkedIn, its new results page (`/jobs/search-results/`) switches to Classic with the same keywords. A query like "python developer in Zürich" is split into keyword and location.
- **Button:** each linkedin.com/jobs page shows a blue **↺ Classic Jobs** button at the bottom left.
- **Location:** start typing a place and pick it from the suggestions (↓/↑ and Enter work too). This uses LinkedIn's exact place, so "Zurich" can't turn into Zurich, Ontario. If you type a place and press Search without picking one, the top suggestion is used, and the header shows which place was matched.
- **Distance:** "City and surroundings" is LinkedIn's default area. Pick "Exact location only" or a radius (8–160 km) to narrow or widen it.
- **Most recent:** LinkedIn's public job search no longer sorts by date, so the extension does the sorting itself and shows the newest jobs first. Getting the first page sorted can take a few seconds longer than "Most relevant".
- **Other filters:** Date posted, Experience level, Job type, Remote/Hybrid/On-site and Easy Apply work the same way they did in classic search.
- **Apply:** **Apply on LinkedIn** opens the job on LinkedIn, where you're signed in, so you can use Easy Apply or save the job. If the company uses its own application site, the button goes straight there.
- **Hide:** the × on a card hides that job, and **Hide company** hides every job from that company. Jobs you've opened turn purple and show "Viewed".
- **Keyboard:** `j`/`k` or ↓/↑ move through the list, and `o` opens the selected job on LinkedIn.
- **Seeing LinkedIn's new view:** click "New LinkedIn view ↗" in the top bar, or add `ljc_skip=1` to a LinkedIn URL.
- **Settings (⚙):** turn the automatic switch on or off, also send the Jobs tab to Classic, hide the button, hide jobs you've already viewed, and manage hidden companies.
## Notes
 
- LinkedIn limits how fast its job data can be loaded. If you click through very quickly, a yellow bar may say "retrying in Xs". The extension waits and retries by itself.
- The results come from LinkedIn's public job search, so features that depend on your account don't appear here: "Top job picks for you", match scores and applicant insights. Open the job on LinkedIn to see them.
- LinkedIn's public job search stops at around 1,000 results per search, so narrow it with filters if needed.
- If LinkedIn changes its public job pages, the list may come back empty. The code that reads them is in `parseCards` and `parseDetail` in `classic.js`.
## Updating to a new version
 
1. Download the new version from this page (**Code**, then **Download ZIP**) and unzip it.
2. Replace the files in your existing folder with the new ones, keeping the same folder.
3. Open `chrome://extensions` and click the circular-arrow **reload** button on the LinkedIn Jobs Classic card.
4. Close any open Jobs Classic tabs, then open a new one.
Your hidden companies and viewed jobs are kept.
 
