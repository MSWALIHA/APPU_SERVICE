import math, urllib.request, urllib.error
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
 for col,typ in [('service_fee','INTEGER DEFAULT 0'),('driver_id','INTEGER'),('cash_collected','INTEGER DEFAULT 0'),('distance_m','INTEGER'),('delivery_fee','INTEGER DEFAULT 0'),('item_total','INTEGER'),('fee_state',"TEXT DEFAULT 'legacy'")]:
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
def delivery_quote(origin,location):
 a,b=coords(origin); x,y=coords(location)
 base=os.environ.get('APPU_ROUTING_URL','https://router.project-osrm.org').rstrip('/')
 url=f'{base}/route/v1/driving/{b},{a};{y},{x}?overview=false'
 try:
  with urllib.request.urlopen(urllib.request.Request(url,headers={'User-Agent':'AppuServicePoint/1.0'}),timeout=10) as r: data=json.load(r)
  meters=round(data['routes'][0]['distance']); assert meters>=0
 except Exception: raise ValueError('Road distance unavailable. Please retry shortly.')
 return {'distance_m':meters,'delivery_fee':round(meters*1.3)}
class H(BaseHTTPRequestHandler):
 def send(self,obj,status=200):
  b=json.dumps(obj,ensure_ascii=False).encode(); self.send_response(status); self.send_header('Content-Type','application/json; charset=utf-8'); self.send_header('Cache-Control','no-store'); self.end_headers(); self.wfile.write(b)
 def do_GET(self): self.handle_request()
 def do_POST(self): self.handle_request()
 def handle_request(self):
  path=urlparse(self.path).path
  if not path.startswith('/api/'):
   f=ROOT/'static'/({'/':'index.html','/admin':'index.html','/driver':'index.html','/style.css':'style.css','/app.js':'app.js'}.get(path,'missing'))
   if not f.exists(): return self.send({'error':'Not found'},404)
   self.send_response(200); self.send_header('Content-Type',{'html':'text/html','css':'text/css','js':'application/javascript'}[f.suffix[1:]]+'; charset=utf-8'); self.end_headers(); self.wfile.write(f.read_bytes()); return
  try:
   n=int(self.headers.get('Content-Length',0)); assert n<=3000000,'Upload too large'; d=json.loads(self.rfile.read(n)) if n else {}; token=self.headers.get('Authorization','').removeprefix('Bearer ')
   with db() as c:
    u=c.execute('SELECT users.* FROM users JOIN sessions ON uid=users.id WHERE token=? AND expires>unixepoch()', (token,)).fetchone(); admin=u and u['role']=='admin'; post=self.command=='POST'
    if path=='/api/catalog': return self.send({'categories':[r[0] for r in c.execute('SELECT name FROM categories ORDER BY rowid')],'products':[dict(r) for r in c.execute('SELECT * FROM products ORDER BY id DESC')]})
    if path in ['/api/register','/api/login'] and post:
     phone=str(d['phone']).strip(); pw=d['password']
     if path.endswith('register'):
      assert re.fullmatch(r'[0-9]{10}',phone) and len(pw)>=8 and d['name'].strip(),'Enter name, 10-digit phone and password of at least 8 characters'; c.execute('INSERT INTO users(name,phone,password,role) VALUES(?,?,?,?)',(d['name'].strip(),phone,hashpw(pw),'customer'))
     user=c.execute('SELECT * FROM users WHERE phone=?',(phone,)).fetchone(); assert user and verify(pw,user['password']),'Invalid login'; t=secrets.token_urlsafe(32); c.execute('INSERT INTO sessions VALUES(?,?,unixepoch()+604800)',(t,user['id'])); return self.send({'token':t,'role':user['role'],'name':user['name']})
    assert u,'Please log in'
    if path=='/api/logout' and post: c.execute('DELETE FROM sessions WHERE token=?',(token,)); return self.send({'ok':True})
    if path=='/api/password' and post:
     assert verify(d['old'],u['password']) and len(d['new'])>=8,'Invalid password'; c.execute('UPDATE users SET password=? WHERE id=?',(hashpw(d['new']),u['id'])); return self.send({'ok':True})
    if path=='/api/orders':
     rows=c.execute('SELECT * FROM orders ORDER BY id DESC') if admin else c.execute('SELECT * FROM orders WHERE driver_id=? ORDER BY id DESC',(u['id'],)) if u['role']=='driver' else c.execute('SELECT * FROM orders WHERE uid=? ORDER BY id DESC',(u['id'],)); return self.send([dict(r) for r in rows])
    if path=='/api/fee-confirm' and post:
     assert u['role']=='customer','Customer access required'; r=c.execute("UPDATE orders SET fee_state='confirmed' WHERE id=? AND uid=? AND fee_state='quoted' AND status='Driver accepted'",(d['id'],u['id'])); assert r.rowcount,'No pending fee to confirm'; return self.send({'ok':True})
    if path=='/api/order' and post:
     assert u['role']=='customer' and d['address'].strip() and d['items'],'Address and cart required'; coords(d.get('location','')); c.execute('BEGIN IMMEDIATE'); items=[]; total=0
     for k,v in d['items'].items():
      q=int(v); p=c.execute('SELECT * FROM products WHERE id=?',(int(k),)).fetchone(); assert p and 0<q<=p['stock'],'Stock changed; refresh cart'; total+=q*p['price']; items.append({'name':p['name'],'qty':q,'price':p['price'],'unit':p['unit'],'product_id':p['id']}); c.execute('UPDATE products SET stock=stock-? WHERE id=?',(q,p['id']))
     r=c.execute('INSERT INTO orders(uid,customer,phone,address,location,items,total,status,distance_m,delivery_fee,item_total,fee_state,service_fee) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',(u['id'],u['name'],u['phone'],d['address'],d.get('location',''),json.dumps(items),total+2000,'New',None,0,total,'pending',2000)); return self.send({'id':r.lastrowid})
    if path=='/api/drivers' and admin:
     return self.send([dict(r) for r in c.execute("SELECT users.id,name,phone,coalesce(online,0) online FROM users LEFT JOIN driver_state ON uid=users.id WHERE role='driver'")])
    if path=='/api/driver-create' and admin and post:
     assert d['name'].strip() and re.fullmatch(r'[0-9]{10}',d['phone']) and len(d['password'])>=10,'Enter name, 10-digit phone and password of at least 10 characters'
     c.execute('INSERT INTO users(name,phone,password,role) VALUES(?,?,?,?)',(d['name'].strip(),d['phone'],hashpw(d['password']),'driver')); return self.send({'ok':True})
    if path=='/api/assign' and admin and post:
     c.execute('BEGIN IMMEDIATE'); assert c.execute("SELECT 1 FROM users WHERE id=? AND role='driver'",(d['driver_id'],)).fetchone(),'Invalid rider'
     r=c.execute("UPDATE orders SET driver_id=? WHERE id=? AND status IN ('Accepted','Preparing','Assigned')",(d['driver_id'],d['id'])); assert r.rowcount,'Accept order first'; c.execute("UPDATE orders SET status='Assigned' WHERE id=?",(d['id'],)); return self.send({'ok':True})
    if path=='/api/driver-state' and u['role']=='driver':
     if post: c.execute('INSERT OR REPLACE INTO driver_state VALUES(?,?)',(u['id'],int(bool(d['online']))))
     r=c.execute('SELECT online FROM driver_state WHERE uid=?',(u['id'],)).fetchone(); return self.send({'online':bool(r and r[0])})
    if path=='/api/driver-step' and u['role']=='driver' and post:
     c.execute('BEGIN IMMEDIATE'); o=c.execute('SELECT * FROM orders WHERE id=? AND driver_id=?',(d['id'],u['id'])).fetchone(); assert o,'Order not assigned to you'
     nxt={'Assigned':'Driver accepted','Driver accepted':'Picked up','Picked up':'Out for delivery','Out for delivery':'Delivered'}.get(o['status']); assert nxt and d['status']==nxt,'Invalid delivery step'
     if nxt=='Driver accepted' and o['fee_state']=='pending':
      quote=delivery_quote(d.get('location',''),o['location']); c.execute("UPDATE orders SET distance_m=?,delivery_fee=?,total=?,fee_state='confirmed' WHERE id=?",(quote['distance_m'],quote['delivery_fee'],o['item_total']+o['service_fee']+quote['delivery_fee'],o['id']))
     if nxt=='Picked up': assert o['fee_state'] in ('legacy','confirmed'),'Delivery fee must be calculated before pickup'
     assert nxt!='Delivered' or d.get('cash_collected') is True,'Confirm cash collection first'
     c.execute('UPDATE orders SET status=?,cash_collected=? WHERE id=?',(nxt,o['total'] if nxt=='Delivered' else 0,o['id'])); return self.send({'ok':True})
    assert admin and post,'Admin access required' 
    if path=='/api/product':
     name=d['name'].strip(); price=int(d['price']); stock=int(d['stock']); photo=d.get('photo',''); assert name and price>0 and stock>=0 and d['unit'].strip(),'Invalid product'; assert c.execute('SELECT 1 FROM categories WHERE name=?',(d['category'],)).fetchone(),'Invalid category'; assert not photo or re.fullmatch(r'data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+',photo),'Invalid image'; vals=(name,d['category'],price,d['unit'],stock,photo)
     if d.get('id'): c.execute('UPDATE products SET name=?,category=?,price=?,unit=?,stock=?,photo=? WHERE id=?',(*vals,d['id']))
     else: c.execute('INSERT INTO products(name,category,price,unit,stock,photo) VALUES(?,?,?,?,?,?)',vals)
    elif path=='/api/delete': c.execute('DELETE FROM products WHERE id=?',(d['id'],))
    elif path=='/api/category':
     name=d['name'].strip(); assert name,'Name required'
     if d.get('old'): c.execute('UPDATE categories SET name=? WHERE name=?',(name,d['old'])); c.execute('UPDATE products SET category=? WHERE category=?',(name,d['old']))
     else: c.execute('INSERT INTO categories VALUES(?)',(name,))
    elif path=='/api/category-delete':
     assert not c.execute('SELECT 1 FROM products WHERE category=?',(d['name'],)).fetchone(),'Remove products first'; c.execute('DELETE FROM categories WHERE name=?',(d['name'],))
    elif path=='/api/status':
     assert d['status'] in ['New','Accepted','Preparing','Cancelled'],'Invalid status'; r=c.execute("UPDATE orders SET status=?,driver_id=NULL WHERE id=? AND status IN ('New','Accepted','Preparing','Assigned','Driver accepted')",(d['status'],d['id'])); assert r.rowcount,'Order cannot be changed after pickup'
    else: return self.send({'error':'Not found'},404)
    return self.send({'ok':True})
  except sqlite3.IntegrityError: self.send({'error':'Already exists'},400)
  except (AssertionError,ValueError,KeyError,TypeError) as e: self.send({'error':str(e) or 'Invalid request'},400)
  except Exception as e: print(e); self.send({'error':'Server error'},500)
if __name__=='__main__':
 print('Appu Service Point: http://localhost:8000 | Admin: http://localhost:8000/admin',flush=True); ThreadingHTTPServer(('0.0.0.0',int(os.environ.get('PORT',8000))),H).serve_forever()
