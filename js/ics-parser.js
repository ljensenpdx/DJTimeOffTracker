// ==========================================
// LIVE RSS FEED PARSER (DJ RESERVATIONS)
// ==========================================
const RSS_FEED_URL = 'https://www.djreservations.com/RSS.axd?id=651584f5-e268-4f5f-a7df-2d5265c21a9e';

function isOnSiteEvent(data) {
    // Kept for backwards compatibility with app.js filter checks.
    // All items in this DJ Reservations feed are real shows.
    return false;
}

function parseMonthNameDate(dateText) {
    if (!dateText) return "";
    const parsed = new Date(dateText.trim() + " 12:00:00");
    if (isNaN(parsed)) return "";
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function formatDjName(rawName) {
    if (!rawName) return "";
    // Converts "Jensen, Lane" -> "Lane" or keeps matching roster name
    const trimmed = rawName.trim();
    if (!trimmed) return "";
    if (trimmed.includes(',')) {
        const parts = trimmed.split(',');
        const first = parts[1].trim();
        const last = parts[0].trim();
        // Check if djSettings uses First Name only (e.g., "Lane") or Full Name ("Lane Jensen")
        if (typeof djSettings !== 'undefined' && djSettings.length > 0) {
            const exactFirst = djSettings.find(d => d.name.toLowerCase() === first.toLowerCase());
            if (exactFirst) return exactFirst.name;
            const exactFull = djSettings.find(d => d.name.toLowerCase() === `${first} ${last}`.toLowerCase());
            if (exactFull) return exactFull.name;
        }
        return first;
    }
    return trimmed;
}

async function loadIcalData() {
    let xmlText = "";

    // 1. Primary Fetch: Via Google Apps Script (Bypasses CORS cleanly)
    try {
        const proxyUrl = `${scriptURL}?action=getRSS&t=${Date.now()}`;
        const res = await fetch(proxyUrl, { redirect: 'follow' });
        if (res.ok) {
            const text = await res.text();
            if (text.includes('<rss') || text.includes('<item>')) {
                xmlText = text;
            }
        }
    } catch (err) {
        console.warn("Apps Script RSS proxy failed, trying public CORS fallback...", err);
    }

    // 2. Fallback Fetch: Public CORS proxy
    if (!xmlText) {
        try {
            const fallbackUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(RSS_FEED_URL)}`;
            const res = await fetch(fallbackUrl);
            if (res.ok) {
                xmlText = await res.text();
            }
        } catch (err) {
            console.error("All RSS fetch methods failed:", err);
            return [];
        }
    }

    if (!xmlText) return [];

    // 3. Parse RSS XML & HTML Description Tables
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, "text/xml");
    const items = Array.from(xmlDoc.querySelectorAll("item"));
    const events = [];

    items.forEach((item, index) => {
        const rawDesc = item.querySelector("description")?.textContent || "";
        
        // Parse the HTML table inside <description> using DOMParser
        const descDoc = parser.parseFromString(rawDesc, "text/html");
        const cells = Array.from(descDoc.querySelectorAll("td"));
        
        const fields = {};
        for (let i = 0; i < cells.length - 1; i++) {
            const label = cells[i].textContent.replace(':', '').trim().toLowerCase();
            if (['id', 'client', 'date', 'time', 'primary dj', 'second dj', 'status', 'type', 'dress code', 'location', 'hotel'].includes(label)) {
                fields[label] = cells[i + 1];
            }
        }

        const id = fields['id'] ? fields['id'].textContent.trim() : String(1000 + index);
        const client = fields['client'] ? fields['client'].textContent.trim() : "Private Client";
        const dateStr = fields['date'] ? parseMonthNameDate(fields['date'].textContent) : "";
        if (!dateStr) return;

        // Parse Time: "From 7:00 PM to 10:00 PM (Setup at 6:00 PM)"
        const timeText = fields['time'] ? fields['time'].textContent.trim() : "";
        const rangeMatch = timeText.match(/From\s+([0-9:]+\s*[APMapm]{2})\s+to\s+([0-9:]+\s*[APMapm]{2})/i);
        const setupMatch = timeText.match(/Setup\s+at\s+([0-9:]+\s*[APMapm]{2})/i);

        const showStart = rangeMatch ? rangeMatch[1].toUpperCase() : "TBD";
        const end = rangeMatch ? rangeMatch[2].toUpperCase() : "TBD";
        const setup = setupMatch ? setupMatch[1].toUpperCase() : showStart;

        const status = fields['status'] ? fields['status'].textContent.trim().toUpperCase() : "BOOKED AND PAID";
        const type = fields['type'] ? fields['type'].textContent.trim().toUpperCase() : "EVENT";

        // Parse Location HTML cell (preserves <br/> line breaks)
        let loc = "Location TBD";
        let siteName = "";
        if (fields['location']) {
            const locHtml = fields['location'].innerHTML;
            const locLines = locHtml
                .split(/<br\s*\/?>/i)
                .map(line => line.replace(/<[^>]+>/g, '').trim())
                .filter(Boolean);

            const addressLines = [];
            locLines.forEach(line => {
                if (/^On Site Location:/i.test(line)) {
                    const val = line.replace(/^On Site Location:\s*/i, '').trim();
                    // Only save site_name if it's a specific spot like "BACKYARD" rather than generic "ON-SITE"
                    if (val && val.toUpperCase() !== 'ON-SITE' && val.toUpperCase() !== 'ONSITE') {
                        siteName = val;
                    }
                } else if (!/^Web Site:/i.test(line) && !/^Contact:/i.test(line) && !/^\(\d{3}\)\s*\d{3}-\d{4}/.test(line)) {
                    addressLines.push(line);
                }
            });
            if (addressLines.length > 0) {
                loc = addressLines.join(', ');
            }
        }

        // Auto-sync DJ assignment from RSS feed if not manually overridden in Google Sheets
        const rssPrimary = fields['primary dj'] ? formatDjName(fields['primary dj'].textContent) : "";
        const rssSecondary = fields['second dj'] ? formatDjName(fields['second dj'].textContent) : "";

        if (rssPrimary || rssSecondary) {
            const existingIdx = assignments.findIndex(a => String(a.id) === String(id));
            if (existingIdx === -1) {
                assignments.push({
                    id: String(id),
                    primary: rssPrimary,
                    secondary: rssSecondary
                });
            } else if (!assignments[existingIdx].primary && !assignments[existingIdx].secondary) {
                assignments[existingIdx].primary = rssPrimary;
                assignments[existingIdx].secondary = rssSecondary;
            }
        }

        events.push({
            id: id,
            date: dateStr,
            client: client,
            type: type,
            setup: setup,
            showStart: showStart,
            end: end,
            loc: loc,
            site_name: siteName,
            status: status,
            client_email: ""
        });
    });

    return events;
}
