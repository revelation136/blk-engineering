"""Project codes such as HC1-GSC-2026: Harbor Center, 1st contract, General Santos City, awarded 2026."""
import re
import unicodedata

from common import rows

# Airport codes where the city has an airport. General Santos uses the local GSC, not the airport's GES.
CITIES = {
    "general santos": "GSC", "gensan": "GSC", "davao": "DVO", "cotabato": "CBO", "cagayan de oro": "CGY",
    "butuan": "BXU", "zamboanga": "ZAM", "surigao": "SUG", "dipolog": "DPL", "pagadian": "PAG",
    "ozamiz": "OZC", "manila": "MNL", "cebu": "CEB", "iloilo": "ILO", "bacolod": "BCD", "tacloban": "TAC",
    "dumaguete": "DGT", "tagbilaran": "TAG", "kalibo": "KLO", "roxas": "RXS", "puerto princesa": "PPS",
    "legazpi": "LGP", "naga": "WNP", "clark": "CRK", "baguio": "BAG", "laoag": "LAO", "tuguegarao": "TUG",
    # No airport of their own
    "koronadal": "KOR", "polomolok": "POL", "tupi": "TUP", "alabel": "ALA", "glan": "GLA",
    "malungon": "MAL", "kidapawan": "KID", "tacurong": "TCR", "digos": "DIG", "tagum": "TGM",
    "quezon city": "QZC", "makati": "MKT", "taguig": "TGG", "pasig": "PSG",
}
# Provinces that contain a city's name, so "Norala, South Cotabato" is not read as Cotabato City.
PROVINCES = re.compile(r"\b(?:(?:north|south) cotabato|metro manila|"
                       r"(?:davao|surigao|zamboanga) (?:del|de) \w+|davao (?:oriental|occidental)|zamboanga sibugay)\b")
SMALL = {"a", "an", "and", "at", "for", "in", "of", "on", "the", "to"}
WORK = {"construction", "expansion", "extension", "improvement", "improvements", "new", "phase", "project",
        "proposed", "rehabilitation", "renovation", "repair", "repairs", "retrofitting", "works"}


def words(value):
    plain = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode()
    return re.findall(r"[a-z0-9]+", plain.lower().replace("'", ""))


def initials(name):
    """Harbor Center Renovation @ Sample Mall -> HC, Harbor Center."""
    main = re.split(r"@|\(|\bat\b|\s[-–—]\s", str(name or ""), maxsplit=1, flags=re.I)[0]
    all_words = [w for w in words(main) or words(name) if not w.isdigit()]
    kept = [w for w in all_words if w not in SMALL | WORK] or all_words
    if not kept:
        return "", ""
    kept = kept[:4]
    letters = kept[0][:3] if len(kept) == 1 else "".join(w[0] for w in kept)
    return letters.upper(), " ".join(w.capitalize() for w in kept)


def city_code(location):
    """General Santos City -> GSC. Unlisted places get three letters from their name."""
    place = " ".join(words(location))
    without = PROVINCES.sub(" ", place)
    found = [(m.start(), code) for city, code in CITIES.items()
             for m in re.finditer(rf"\b{city}\b", without)]
    if found:
        return max(found)[1]
    parts = [PROVINCES.sub(" ", " ".join(words(p))).split() for p in str(location or "").split(",")]
    parts = [[w for w in p if not w.isdigit()] for p in parts]
    named = ([p for p in parts if p] or [place.split()])[-1]
    if not named:
        return ""
    if len(named) >= 3:
        return "".join(w[0] for w in named[:3]).upper()
    return (named[0][:3] if len(named) == 1 else named[0][0] + named[1][:2]).upper()


def ordinal(n):
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def suggest(db, company, name, location, year, parent=None, several=False):
    """Return the next free code and what each part means."""
    short, meaning = initials(name)
    family = parent and re.fullmatch(r"([A-Z]+)\d*(?:-([A-Z]{2,4}))?-\d{4}", parent["code"])
    if family:  # contracts share the main project's letters and city: HC1-GSC-2026, HC2-GSC-2026
        short, meaning = family[1], parent["name"]
    elif parent:
        base = parent["code"][:25]
        taken = [p["code"] for p in rows(db, "SELECT code FROM projects WHERE company_id = ?", company)]
        number = next(n for n in range(1, 10_000) if f"{base}-{n}" not in taken)
        return {"code": f"{base}-{number}", "meaning": f"{ordinal(number)} contract of {parent['name']}"}
    if not short:
        return {"code": "", "meaning": ""}
    known = rows(db, "SELECT code, location FROM projects WHERE company_id = ?", company)
    city = city_code(location)
    for p in known:  # use the city code this company already chose for the same place
        used = re.fullmatch(r"[A-Z]+\d*-([A-Z]{2,4})-\d{4}", p["code"])
        if used and location and words(p["location"]) == words(location):
            city = used[1]
    if family:
        city, location = family[2] or "", parent["location"] or location or family[2]
    tail = f"-{city}" if city else ""
    if several:  # the main project has no number; its contracts do
        return {"code": f"{short}{tail}-{year}", "meaning": ", ".join(
            [f"{short} = {meaning}", *([f"{city} = {' '.join(str(location).split())[:60]}"] if city else []),
             f"{year} = year awarded"])}
    pattern = re.compile(rf"{short}(\d{{1,4}}){tail}-\d{{4}}")
    number = max((int(m[1]) for p in known if (m := pattern.fullmatch(p["code"]))), default=0) + 1
    parts = [f"{short} = {meaning}", f"{number} = {ordinal(number)} contract"]
    if city:
        parts.append(f"{city} = {' '.join(str(location).split())[:60]}")
    parts.append(f"{year} = year awarded")
    return {"code": f"{short}{number}{tail}-{year}", "meaning": ", ".join(parts)}
