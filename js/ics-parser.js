// ==========================================
// LIVE RSS FEED PARSER (DJ RESERVATIONS)
// ==========================================
const RSS_FEED_URL = 'https://www.djreservations.com/RSS.axd?id=651584f5-e268-4f5f-a7df-2d5265c21a9e';
const EXPECTED_CHANNEL_TITLE = "event listing for all dj's";

function isOnSiteEvent(data) {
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
    const trimmed = rawName.trim();
    if (!trimmed) return "";
    if (trimmed.includes(',')) {
        const parts = trimmed.split(',');
        const first = parts[1].trim();
        const last = parts[0].trim();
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

function isValidDjReservationsRss(xmlText) {
    if (!xmlText || !xmlText.includes('<rss')) return false;
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, "text/xml");
    const channelTitle = xmlDoc.querySelector("channel > title")?.textContent?.trim().toLowerCase() || "";
    return channelTitle.includes(EXPECTED_CHANNEL_TITLE) || xmlDoc.querySelectorAll("item").length > 0;
}

async function fetchRssXml() {
    // 1. Primary: Google Apps Script Proxy (Bypasses browser CORS & login loop)
    try {
        const proxyUrl = `${scriptURL}?action=getRSS&t=${Date.now()}`;
        const res = await fetch(proxyUrl, { redirect: 'follow' });
        if (res.ok) {
            const text = await res.text();
            if (isValidDjReservationsRss(text)) {
                return text;
            }
        }
    } catch (err) {
        console.warn("Apps Script RSS proxy failed:", err);
    }

    // 2. Secondary: Direct browser fetch (works if CORS headers allow)
    try {
        const res = await fetch(`${RSS_FEED_URL}&t=${Date.now()}`, {
            method: 'GET',
            credentials: 'include',
            redirect: 'follow'
        });
        if (res.ok) {
            const text = await res.text();
            if (isValidDjReservationsRss(text)) {
                return text;
            }
        }
    } catch (err) {
        console.warn("Direct browser fetch blocked by CORS:", err);
    }

    throw new Error("RSS_UNREACHABLE");
}

async function loadIcalData(throwOnFail = false) {
    let xmlText = "";

    try {
        xmlText = await fetchRssXml();
        localStorage.setItem('fs_cached_rss_xml', xmlText);
    } catch (err) {
        if (throwOnFail) throw err;
        xmlText = localStorage.getItem('fs_cached_rss_xml') || "";
    }

    if (!xmlText) return [];

    // Parse RSS XML & HTML Description Tables
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, "text/xml");
    
    // Verify channel title matches "Event listing for all DJ's"
    const channelTitle = xmlDoc.querySelector("channel > title")?.textContent?.trim() || "";
    console.log("Loaded RSS Channel:", channelTitle);

    const items = Array.from(xmlDoc.querySelectorAll("item"));
    const events = [];

    items.forEach((item, index) => {
        const rawDesc = item.querySelector("description")?.textContent || "";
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

        const timeText = fields['time'] ? fields['time'].textContent.trim() : "";
        const rangeMatch = timeText.match(/From\s+([0-9:]+\s*[APMapm]{2})\s+to\s+([0-9:]+\s*[APMapm]{2})/i);
        const setupMatch = timeText.match(/Setup\s+at\s+([0-9:]+\s*[APMapm]{2})/i);

        const showStart = rangeMatch ? rangeMatch[1].toUpperCase() : "TBD";
        const end = rangeMatch ? rangeMatch[2].toUpperCase() : "TBD";
        const setup = setupMatch ? setupMatch[1].toUpperCase() : showStart;

        const status = fields['status'] ? fields['status'].textContent.trim().toUpperCase() : "BOOKED AND PAID";
        const type = fields['type'] ? fields['type'].textContent.trim().toUpperCase() : "EVENT";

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
