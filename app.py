import time, math, urllib.request, urllib.error
import os, sqlite3, json, secrets, hashlib, hmac, re, base64
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse
from pathlib import Path
ROOT=Path(__file__).parent
DB=Path(os.environ.get('APPU_DB_PATH', str(ROOT/'store.db')))
DB.parent.mkdir(parents=True, exist_ok=True)
CATS=['Fruits','Vegetables','Groceries','Chicken','Mutton','Fish','Eggs']
def db():
 c=sqlite3.connect(DB,timeout=15); c.row_factory=sqlite3.Row; return c
def hashpw(p,s=None):
 s=s or secrets.token_hex(16); return s+':'+hashlib.pbkdf2_hmac('sha256',p.encode(),s.encode(),240000).hex()
def verify(p,h): return hmac.compare_digest(hashpw(p,h.split(':')[0]),h)
with db() as c:
 c.executescript('''CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,name TEXT,phone TEXT UNIQUE,password TEXT,role TEXT); CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,uid INTEGER,expires INTEGER); CREATE TABLE IF NOT EXISTS categories(name TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS products(id INTEGER PRIMARY KEY,name TEXT,category TEXT,price INTEGER,unit TEXT,stock INTEGER,photo TEXT); CREATE TABLE IF NOT EXISTS orders(id INTEGER PRIMARY KEY,uid INTEGER,customer TEXT,phone TEXT,address TEXT,location TEXT,items TEXT,total INTEGER,status TEXT,created TEXT DEFAULT CURRENT_TIMESTAMP);''')
 for col,typ in [('payment_link','TEXT'),('tracking','INTEGER DEFAULT 0'),('last_gps','TEXT'),('last_gps_at','REAL'),('payment_state',"TEXT DEFAULT 'legacy'"),('payment_method','TEXT'),('service_fee','INTEGER DEFAULT 0'),('driver_id','INTEGER'),('cash_collected','INTEGER DEFAULT 0'),('distance_m','INTEGER'),('delivery_fee','INTEGER DEFAULT 0'),('item_total','INTEGER'),('fee_state',"TEXT DEFAULT 'legacy'")]:
  if col not in [r[1] for r in c.execute('PRAGMA table_info(orders)')]: c.execute(f'ALTER TABLE orders ADD COLUMN {col} {typ}')
 c.execute("UPDATE orders SET fee_state='confirmed' WHERE fee_state='quoted'")
 c.execute('CREATE TABLE IF NOT EXISTS driver_state(uid INTEGER PRIMARY KEY, online INTEGER DEFAULT 0)')
 if not c.execute('SELECT 1 FROM users WHERE role="admin"').fetchone():
  pw=os.environ.get('APPU_ADMIN_PASSWORD') or secrets.token_urlsafe(12); c.execute('INSERT INTO users(name,phone,password,role) VALUES(?,?,?,?)',('Store admin','admin',hashpw(pw),'admin')); print('Admin initialized.' if os.environ.get('APPU_ADMIN_PASSWORD') else 'INITIAL ADMIN LOGIN: admin / '+pw,flush=True)
  c.executemany('INSERT OR IGNORE INTO categories VALUES(?)',[(x,) for x in CATS])
 reset_pw=os.environ.get('APPU_ADMIN_RESET_PASSWORD')
 if reset_pw and len(reset_pw)<12: print('Admin reset skipped: password too short',flush=True)
 if reset_pw and len(reset_pw)>=12:
  c.execute("UPDATE users SET password=? WHERE phone='admin' AND role='admin'",(hashpw(reset_pw),))
  c.execute("DELETE FROM sessions WHERE uid IN (SELECT id FROM users WHERE phone='admin' AND role='admin')")
  print('Admin password reset successful.',flush=True)
def coords(value):
 try:
  a,b=map(float,value.split(',')); assert math.isfinite(a) and math.isfinite(b) and -90<=a<=90 and -180<=b<=180
  return a,b
 except Exception: raise ValueError('Enter valid GPS coordinates or use current location')
def razor(path,data=None):
 key=os.environ.get('RAZORPAY_KEY_ID'); secret=os.environ.get('RAZORPAY_KEY_SECRET'); assert key and secret,'Online payment not configured yet'
 auth=base64.b64encode((key+':'+secret).encode()).decode()
 req=urllib.request.Request('https://api.razorpay.com/v1/'+path,data=json.dumps(data).encode() if data is not None else None,headers={'Authorization':'Basic '+auth,'Content-Type':'application/json'})
 try:
  with urllib.request.urlopen(req,timeout=15) as r: return json.load(r)
