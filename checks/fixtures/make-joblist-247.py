# Makes checks/fixtures/joblist-247-*.pdf: pretend Back Office "Joblist" PDFs laid out like
# Airport Parking Bay's real ones (dates above the name, times below, long values wrapped down
# their column), with made-up people, phones, references and plates. No real customer data.
#   python3 checks/fixtures/make-joblist-247.py
import os
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, landscape

HERE = os.path.dirname(os.path.abspath(__file__))
COLS = [("ID", 20), ("Customer", 95), ("Mobile No", 175), ("Departure Date", 245), ("Return Date", 315),
        ("Vehicle Reg", 385), ("Make & Model", 445), ("Colour", 530), ("Flight", 585), ("Location", 640), ("Notes", 700)]

def sheet(path, title, rows):
    c = canvas.Canvas(path, pagesize=landscape(A4)); c.setFont("Helvetica", 7)
    y = 560; c.drawString(20, y, title); y -= 24
    for name, x in COLS: c.drawString(x, y, name)
    y -= 22
    for r in rows:
        # line above: the dates; middle: the rest; below: the times and wrapped tails
        c.drawString(245, y + 6, r["dd"]); c.drawString(315, y + 6, r["rd"])
        for (k, x) in [("id", 20), ("name", 95), ("phone", 175), ("reg", 385), ("make", 445), ("colour", 530), ("flight", 585), ("loc", 640), ("note", 700)]:
            if r.get(k): c.drawString(x, y, r[k])
        c.drawString(245, y - 6, r["dt"]); c.drawString(315, y - 6, r["rt"])
        if r.get("id2"): c.drawString(20, y - 6, r["id2"])
        y -= 34
    c.save()

drops = [
  dict(id="* VIP APB-", id2="9001", name="Alex Example", phone="07000 000001", dd="10/12/2026", dt="05:30", rd="15/12/2026", rt="22:40", reg="ZZ01 AAA", make="Ford Focus", colour="Blue", flight="U2 2154", loc="Yard A", note="Key in box"),
  dict(id="CAP-18-900001", name="Sam Sample", phone="07000 000002", dd="08/12/2026", dt="06:10", rd="15/12/2026", rt="14:05", reg="ZZ02 BBB", make="Vauxhall Corsa", colour="Red", flight="TBC"),
  dict(id="P4U-1-900002", name="Jo Placeholder", phone="07000 000003", dd="11/12/2026", dt="09:00", rd="15/12/2026", rt="17:20", reg="ZZ03 CCC", make="Kia Ceed", colour="Grey", flight="FR 1234"),
  dict(id="CPD-19-900003", name="Pat Fictional", phone="07000 000004", dd="12/12/2026", dt="12:45", rd="15/12/2026", rt="23:55", reg="ZZ04 DDD", make="Toyota Yaris", colour="White", flight="W6 1601"),
  dict(id="APB-9002", name="Chris Madeup", phone="07000 000005", dd="09/12/2026", dt="04:20", rd="15/12/2026", rt="08:15", reg="ZZ05 EEE", make="BMW 320d", colour="Black", flight="EZY2001"),
]
picks = [
  dict(id="APB-9003", name="Robin Notreal", phone="07000 000006", dd="16/12/2026", dt="05:00", rd="20/12/2026", rt="21:00", reg="ZZ06 FFF", make="Audi A3", colour="Silver"),
  dict(id="CAP-18-900004", name="Dana Pretend", phone="07000 000007", dd="16/12/2026", dt="07:30", rd="19/12/2026", rt="13:15", reg="ZZ07 GGG", make="Mini Cooper", colour="Green"),
]
sheet(os.path.join(HERE, "joblist-247-drops.pdf"), "Joblist DROPS", drops)
sheet(os.path.join(HERE, "joblist-247-picks.pdf"), "Joblist PICKS", picks)
print("ok")
