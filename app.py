import time
import math
import urllib.request
import urllib.error
import os
import sqlite3
import json
import secrets
import hashlib
import hmac
import re
import base64

from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse
from pathlib import Path

ROOT = Path(__file__).parent
DB = Path(os.environ.get('APPU_DB_PATH', str(ROOT / 'store.db')))
DB.parent.mkdir(parents=True, exist_ok=True)

CATS = [
    'Fruits', 'Vegetables', 'Groceries',
    'Chicken', 'Mutton', 'Fish', 'Eggs'
]


def db():
    c = sqlite3.connect(DB, timeout=15)
    c.row_factory = sqlite3.Row
    return c


def hashpw(p, s=None):
    s = s or secrets.token_hex(16)
    return s + ':' + hashlib.pbkdf2_hmac(
        'sha256', p.encode(), s.encode(), 240000
    ).hex()


def verify(p, h):
    return hmac.compare_digest(
        hashpw(p, h.split(':')[0]), h
    )


# DATABASE INITIALIZATION

with db() as c:
    c.executescript('''
        CREATE TABLE IF NOT EXISTS users(
            id INTEGER PRIMARY KEY,
            name TEXT,
            phone TEXT UNIQUE,
            password TEXT,
            role TEXT
        );

        CREATE TABLE IF NOT EXISTS sessions(
            token TEXT PRIMARY KEY,
            uid INTEGER,
            expires INTEGER
        );

        CREATE TABLE IF NOT EXISTS categories(
            name TEXT PRIMARY KEY
        );

        CREATE TABLE IF NOT EXISTS products(
            id INTEGER PRIMARY KEY,
            name TEXT,
            category TEXT,
            price INTEGER,
            unit TEXT,
            stock INTEGER,
            photo TEXT
        );

        CREATE TABLE IF NOT EXISTS orders(
            id INTEGER PRIMARY KEY,
            uid INTEGER,
            customer TEXT,
            phone TEXT,
            address TEXT,
            location TEXT,
            items TEXT,
            total INTEGER,
            status TEXT,
            created TEXT DEFAULT CURRENT_TIMESTAMP
        );
    ''')

    columns = [
        ('payment_link', 'TEXT'),
        ('tracking', 'INTEGER DEFAULT 0'),
        ('gps_gap', 'INTEGER DEFAULT 0'),
        ('last_gps', 'TEXT'),
        ('last_gps_at', 'REAL'),
        ('payment_state', "TEXT DEFAULT 'legacy'"),
        ('payment_method', 'TEXT'),
        ('service_fee', 'INTEGER DEFAULT 0'),
        ('driver_id', 'INTEGER'),
        ('cash_collected', 'INTEGER DEFAULT 0'),
        ('distance_m', 'INTEGER'),
        ('delivery_fee', 'INTEGER DEFAULT 0'),
        ('item_total', 'INTEGER'),
        ('fee_state', "TEXT DEFAULT 'legacy'")
    ]

    existing = [
        r[1] for r in
        c.execute('PRAGMA table_info(orders)')
    ]

    for col, typ in columns:
        if col not in existing:
            c.execute(
                f'ALTER TABLE orders ADD COLUMN {col} {typ}'
            )

    c.execute(
        "UPDATE orders SET fee_state='confirmed' "
        "WHERE fee_state='quoted'"
    )

    c.execute('''
        CREATE TABLE IF NOT EXISTS driver_state(
            uid INTEGER PRIMARY KEY,
            online INTEGER DEFAULT 0
        )
    ''')

    if not c.execute(
        "SELECT 1 FROM users WHERE role='admin'"
    ).fetchone():

        pw = os.environ.get(
            'APPU_ADMIN_PASSWORD'
        ) or secrets.token_urlsafe(12)

        c.execute(
            '''
            INSERT INTO users(name,phone,password,role)
            VALUES(?,?,?,?)
            ''',
            ('Store admin', 'admin', hashpw(pw), 'admin')
        )

        print(
            'Admin initialized.'
            if os.environ.get('APPU_ADMIN_PASSWORD')
            else 'INITIAL ADMIN LOGIN: admin / ' + pw,
            flush=True
        )

        c.executemany(
            'INSERT OR IGNORE INTO categories VALUES(?)',
            [(x,) for x in CATS]
        )

    reset_pw = os.environ.get(
        'APPU_ADMIN_RESET_PASSWORD'
    )

    if reset_pw and len(reset_pw) < 12:
        print(
            'Admin reset skipped: password too short',
            flush=True
        )

    if reset_pw and len(reset_pw) >= 12:
        c.execute(
            """
            UPDATE users SET password=?
            WHERE phone='admin' AND role='admin'
            """,
            (hashpw(reset_pw),)
        )

        c.execute("""
            DELETE FROM sessions
            WHERE uid IN (
                SELECT id FROM users
                WHERE phone='admin' AND role='admin'
            )
        """)

        print('Admin password reset successful.', flush=True)


# GPS COORDINATES

def coords(value):
    try:
        a, b = map(float, value.split(','))

        assert (
            math.isfinite(a)
            and math.isfinite(b)
            and -90 <= a <= 90
            and -180 <= b <= 180
        )

        return a, b

    except Exception:
        raise ValueError(
            'Enter valid GPS coordinates or use current location'
        )


# RAZORPAY PAYMENT

def razor(path, data=None):
    key = os.environ.get('RAZORPAY_KEY_ID')
    secret = os.environ.get('RAZORPAY_KEY_SECRET')

    assert key and secret, 'Online payment not configured yet'

    auth = base64.b64encode(
        (key + ':' + secret).encode()
    ).decode()

    req = urllib.request.Request(
        'https://api.razorpay.com/v1/' + path,
        data=json.dumps(data).encode()
        if data is not None else None,
        headers={
            'Authorization': 'Basic ' + auth,
            'Content-Type': 'application/json'
        }
    )

    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)

    except Exception:
        raise ValueError(
            'Payment provider unavailable; retry or contact store'
        )


# GPS DISTANCE

def gps_distance(a, b):
    x, y = map(math.radians, coords(a))
    z, w = map(math.radians, coords(b))

    h = (
        math.sin((z-x)/2)**2
        + math.cos(x)
        * math.cos(z)
        * math.sin((w-y)/2)**2
    )

    return (
        6371000 * 2
        * math.asin(min(1, math.sqrt(max(0, h))))
    )


# DELIVERY AREA VALIDATION

def validate_delivery_area(location):
    lat, lon = coords(location)

    normalized = f'{lat:.7f},{lon:.7f}'

    if gps_distance(
        '14.4644,75.9218', normalized
    ) > 15000:

        raise ValueError(
            'Location outside Davanagere delivery area'
        )

    return normalized


# RIDER GPS TRACKING

def sample(c, o, d):
    loc = validate_delivery_area(
        d.get('location', '')
    )

    accuracy = float(
        d.get('accuracy', 999)
    )

    assert 0 < accuracy <= 25, (
        'GPS accuracy too low; move outdoors and retry'
    )

    now = float(d.get('timestamp', time.time()*1000))/1000
    assert math.isfinite(now) and now <= time.time()+10 and now >= time.time()-86400, 'Invalid GPS timestamp'
    last = o['last_gps']
    meters = o['distance_m'] or 0

    if last:
        dt = now - o['last_gps_at']
        delta = gps_distance(last, loc)

        if dt <= 0:
            return meters
        if dt > 30:
            c.execute('UPDATE orders SET gps_gap=1 WHERE id=?', (o['id'],))

        assert delta <= max(50, dt * 35), (
            'GPS jump rejected; retry'
        )

        if delta < max(8, accuracy / 2):
            c.execute(
                '''
                UPDATE orders SET last_gps_at=?
                WHERE id=?
                ''',
                (now, o['id'])
            )

            return meters

        meters += round(delta)

    c.execute(
        '''
        UPDATE orders
        SET last_gps=?,last_gps_at=?,distance_m=?
        WHERE id=?
        ''',
        (loc, now, meters, o['id'])
    )

    return meters


# OLD ORDER DELIVERY QUOTE

def delivery_quote(origin, location):
    a, b = coords(origin)
    x, y = coords(location)

    base = os.environ.get(
        'APPU_ROUTING_URL',
        'https://router.project-osrm.org'
    ).rstrip('/')

    url = (
        f'{base}/route/v1/driving/'
        f'{b},{a};{y},{x}?overview=false'
    )

    try:
        req = urllib.request.Request(
            url,
            headers={
                'User-Agent': 'AppuServicePoint/1.0'
            }
        )

        with urllib.request.urlopen(req, timeout=10) as r:
            data = json.load(r)

        meters = round(data['routes'][0]['distance'])

        assert meters >= 0

    except Exception:
        raise ValueError(
            'Road distance unavailable. Please retry shortly.'
        )

    return {
        'distance_m': meters,
        'delivery_fee': round(meters * 1.3)
    }


# WEBSITE SERVER

class H(BaseHTTPRequestHandler):

    def send(self, obj, status=200):
        b = json.dumps(
            obj, ensure_ascii=False
        ).encode()

        self.send_response(status)

        self.send_header(
            'Content-Type',
            'application/json; charset=utf-8'
        )

        self.send_header(
            'Cache-Control', 'no-store'
        )

        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request()

    def handle_request(self):
        path = urlparse(self.path).path

        # STATIC FILES

        if not path.startswith('/api/'):
            files = {
                '/': 'index.html',
                '/admin': 'index.html',
                '/driver': 'index.html',
                '/style.css': 'style.css',
                '/app.js': 'app.js'
            }

            f = ROOT / 'static' / files.get(
                path, 'missing'
            )

            if not f.exists():
                return self.send(
                    {'error': 'Not found'}, 404
                )

            types = {
                'html': 'text/html',
                'css': 'text/css',
                'js': 'application/javascript'
            }

            self.send_response(200)

            self.send_header(
                'Content-Type',
                types[f.suffix[1:]] + '; charset=utf-8'
            )

            self.send_header(
                'Cache-Control', 'no-cache'
            )

            self.end_headers()
            self.wfile.write(f.read_bytes())

            return

        try:
            n = int(
                self.headers.get('Content-Length', 0)
            )

            assert 0 <= n <= 3000000, 'Upload too large'

            d = json.loads(
                self.rfile.read(n)
            ) if n else {}

            token = self.headers.get(
                'Authorization', ''
            ).removeprefix('Bearer ')

            with db() as c:
                u = c.execute(
                    '''
                    SELECT users.*
                    FROM users
                    JOIN sessions ON uid=users.id
                    WHERE token=?
                    AND expires>unixepoch()
                    ''',
                    (token,)
                ).fetchone()

                admin = u and u['role'] == 'admin'
                post = self.command == 'POST'

                # PRODUCT CATALOG

                if path == '/api/catalog':
                    return self.send({
                        'categories': [
                            r[0] for r in c.execute(
                                '''
                                SELECT name FROM categories
                                ORDER BY rowid
                                '''
                            )
                        ],
                        'products': [
                            dict(r) for r in c.execute(
                                '''
                                SELECT * FROM products
                                ORDER BY id DESC
                                '''
                            )
                        ]
                    })

                # LOGIN AND REGISTRATION

                if path in (
                    '/api/register', '/api/login'
                ) and post:

                    phone = str(d['phone']).strip()
                    pw = d['password']

                    if path.endswith('register'):
                        assert (
                            re.fullmatch(r'[0-9]{10}', phone)
                            and len(pw) >= 8
                            and d['name'].strip()
                        ), 'Enter valid registration details'

                        c.execute(
                            '''
                            INSERT INTO users(
                                name,phone,password,role
                            )
                            VALUES(?,?,?,?)
                            ''',
                            (
                                d['name'].strip(),
                                phone,
                                hashpw(pw),
                                'customer'
                            )
                        )

                    user = c.execute(
                        'SELECT * FROM users WHERE phone=?',
                        (phone,)
                    ).fetchone()

                    assert (
                        user and verify(pw, user['password'])
                    ), 'Invalid login'

                    t = secrets.token_urlsafe(32)

                    c.execute(
                        '''
                        INSERT INTO sessions
                        VALUES(?,?,unixepoch()+604800)
                        ''',
                        (t, user['id'])
                    )

                    return self.send({
                        'token': t,
                        'role': user['role'],
                        'name': user['name']
                    })

                assert u, 'Please log in'

                # LOGOUT

                if path == '/api/logout' and post:
                    c.execute(
                        'DELETE FROM sessions WHERE token=?',
                        (token,)
                    )

                    return self.send({'ok': True})

                # CHANGE PASSWORD

                if path == '/api/password' and post:
                    assert (
                        verify(d['old'], u['password'])
                        and len(d['new']) >= 8
                    ), 'Invalid password'

                    c.execute(
                        '''
                        UPDATE users SET password=?
                        WHERE id=?
                        ''',
                        (hashpw(d['new']), u['id'])
                    )

                    return self.send({'ok': True})

                # ORDER HISTORY

                if path == '/api/orders':
                    if admin:
                        rows = c.execute(
                            '''
                            SELECT * FROM orders
                            ORDER BY id DESC
                            '''
                        )

                    elif u['role'] == 'driver':
                        rows = c.execute(
                            '''
                            SELECT * FROM orders
                            WHERE driver_id=?
                            ORDER BY id DESC
                            ''',
                            (u['id'],)
                        )

                    else:
                        rows = c.execute(
                            '''
                            SELECT * FROM orders
                            WHERE uid=?
                            ORDER BY id DESC
                            ''',
                            (u['id'],)
                        )

                    result = [dict(r) for r in rows]

                    if u['role'] == 'customer':
                        for order in result:
                            for field in (
                                'last_gps',
                                'last_gps_at',
                                'distance_m',
                                'payment_link'
                            ):
                                order.pop(field, None)

                    return self.send(result)

                # LEGACY FEE CONFIRMATION

                if path == '/api/fee-confirm' and post:
                    assert (
                        u['role'] == 'customer'
                    ), 'Customer access required'

                    r = c.execute(
                        """
                        UPDATE orders SET fee_state='confirmed'
                        WHERE id=? AND uid=?
                        AND fee_state='quoted'
                        AND status='Driver accepted'
                        """,
                        (d['id'], u['id'])
                    )

                    assert r.rowcount, 'No pending fee to confirm'

                    return self.send({'ok': True})

                # PLACE NEW ORDER

                if path == '/api/order' and post:
                    assert (
                        u['role'] == 'customer'
                        and d['address'].strip()
                        and d['items']
                    ), 'Address and cart required'

                    confirmed_location = validate_delivery_area(
                        d.get('location', '')
                    )

                    c.execute('BEGIN IMMEDIATE')

                    items = []
                    total = 0

                    for k, v in d['items'].items():
                        q = int(v)

                        p = c.execute(
                            'SELECT * FROM products WHERE id=?',
                            (int(k),)
                        ).fetchone()

                        assert (
                            p and 0 < q <= p['stock']
                        ), 'Stock changed; refresh cart'

                        total += q * p['price']

                        items.append({
                            'name': p['name'],
                            'qty': q,
                            'price': p['price'],
                            'unit': p['unit'],
                            'product_id': p['id']
                        })

                        c.execute(
                            '''
                            UPDATE products
                            SET stock=stock-?
                            WHERE id=?
                            ''',
                            (q, p['id'])
                        )

                    r = c.execute(
                        '''
                        INSERT INTO orders(
                            uid,customer,phone,address,
                            location,items,total,status,
                            distance_m,delivery_fee,item_total,
                            fee_state,service_fee
                        )
                        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
                        ''',
                        (
                            u['id'],
                            u['name'],
                            u['phone'],
                            d['address'].strip(),
                            confirmed_location,
                            json.dumps(items),
                            total + 2000,
                            'New',
                            None,
                            0,
                            total,
                            'pending',
                            2000
                        )
                    )

                    c.execute(
                        """
                        UPDATE orders
                        SET tracking=1,payment_state='pending'
                        WHERE id=?
                        """,
                        (r.lastrowid,)
                    )

                    return self.send({'id': r.lastrowid})

                # RIDER LIST

                if path == '/api/drivers' and admin:
                    return self.send([
                        dict(r) for r in c.execute(
                            """
                            SELECT users.id,name,phone,
                            coalesce(online,0) online
                            FROM users
                            LEFT JOIN driver_state
                            ON uid=users.id
                            WHERE role='driver'
                            """
                        )
                    ])

                # CREATE RIDER

                if path == '/api/driver-create' and admin and post:
                    assert (
                        d['name'].strip()
                        and re.fullmatch(
                            r'[0-9]{10}', d['phone']
                        )
                        and len(d['password']) >= 10
                    ), 'Enter valid rider details'

                    c.execute(
                        '''
                        INSERT INTO users(
                            name,phone,password,role
                        )
                        VALUES(?,?,?,?)
                        ''',
                        (
                            d['name'].strip(),
                            d['phone'],
                            hashpw(d['password']),
                            'driver'
                        )
                    )

                    return self.send({'ok': True})

                # ASSIGN RIDER

                if path == '/api/assign' and admin and post:
                    c.execute('BEGIN IMMEDIATE')

                    assert c.execute(
                        """
                        SELECT 1 FROM users
                        WHERE id=? AND role='driver'
                        """,
                        (d['driver_id'],)
                    ).fetchone(), 'Invalid rider'

                    r = c.execute(
                        """
                        UPDATE orders SET driver_id=?
                        WHERE id=?
                        AND status IN (
                            'Accepted','Preparing','Assigned'
                        )
                        """,
                        (d['driver_id'], d['id'])
                    )

                    assert r.rowcount, 'Accept order first'

                    c.execute(
                        """
                        UPDATE orders SET status='Assigned'
                        WHERE id=?
                        """,
                        (d['id'],)
                    )

                    return self.send({'ok': True})

                # RIDER ONLINE STATUS

                if (
                    path == '/api/driver-state'
                    and u['role'] == 'driver'
                ):
                    if post:
                        c.execute(
                            '''
                            INSERT OR REPLACE INTO driver_state
                            VALUES(?,?)
                            ''',
                            (
                                u['id'],
                                int(bool(d['online']))
                            )
                        )

                    r = c.execute(
                        '''
                        SELECT online FROM driver_state
                        WHERE uid=?
                        ''',
                        (u['id'],)
                    ).fetchone()

                    return self.send({
                        'online': bool(r and r[0])
                    })

                # RIDER DELIVERY AND GPS

                if (
                    path == '/api/driver-step'
                    and u['role'] == 'driver'
                    and post
                ):
                    c.execute('BEGIN IMMEDIATE')

                    o = c.execute(
                        '''
                        SELECT * FROM orders
                        WHERE id=? AND driver_id=?
                        ''',
                        (d['id'], u['id'])
                    ).fetchone()

                    assert o, 'Order not assigned to you'

                    if d['status'] == 'GPS':
                        assert (
                            o['tracking']
                            and o['status'] in (
                                'Picked up',
                                'Out for delivery'
                            )
                        ), 'Tracking not active'

                        meters = sample(c, o, d)

                        c.commit()
                        return self.send({
                            'distance_m': meters,
                            'gps_gap': c.execute('SELECT gps_gap FROM orders WHERE id=?',(o['id'],)).fetchone()[0]
                        })

                    nxt = {
                        'Assigned': 'Driver accepted',
                        'Driver accepted': 'Out for delivery' if o['tracking'] else 'Picked up',
                        'Picked up': 'Out for delivery',
                        'Out for delivery': 'Delivered'
                    }.get(o['status'])

                    assert (
                        nxt and d['status'] == nxt
                    ), 'Invalid delivery step'

                    if o['tracking']:

                        if nxt == 'Driver accepted':
                            assert not c.execute(
                                """
                                SELECT 1 FROM orders
                                WHERE driver_id=?
                                AND tracking=1
                                AND status IN (
                                    'Driver accepted',
                                    'Picked up',
                                    'Out for delivery'
                                )
                                """,
                                (u['id'],)
                            ).fetchone(), 'Finish current journey first'

                        if nxt == 'Out for delivery' and o['status'] == 'Driver accepted':
                            c.execute('UPDATE orders SET last_gps=NULL,last_gps_at=NULL,distance_m=0,gps_gap=0 WHERE id=?', (o['id'],))
                            o = c.execute('SELECT * FROM orders WHERE id=?', (o['id'],)).fetchone()
                            sample(c, o, d)

                        if nxt == 'Delivered':
                            assert gps_distance(
                                d.get('location', ''),
                                o['location']
                            ) <= 50, (
                                'Move closer to customer delivery point'
                            )

                            meters = sample(c, o, d)

                            fee = round(meters * 1.1)

                            final_total = (
                                o['item_total']
                                + o['service_fee']
                                + fee
                            )

                            c.execute(
                                """
                                UPDATE orders
                                SET delivery_fee=?,
                                    total=?,
                                    fee_state='confirmed',
                                    payment_state='unpaid'
                                WHERE id=?
                                """,
                                (
                                    fee,
                                    final_total,
                                    o['id']
                                )
                            )

                        c.execute(
                            '''
                            UPDATE orders SET status=?
                            WHERE id=?
                            ''',
                            (nxt, o['id'])
                        )

                        c.commit()
                        return self.send({'ok': True})

                    # LEGACY ORDERS

                    if (
                        nxt == 'Driver accepted'
                        and o['fee_state'] == 'pending'
                    ):
                        quote = delivery_quote(
                            validate_delivery_area(
                                d.get('location', '')
                            ),
                            o['location']
                        )

                        c.execute(
                            """
                            UPDATE orders
                            SET distance_m=?,
                                delivery_fee=?,
                                total=?,
                                fee_state='confirmed'
                            WHERE id=?
                            """,
                            (
                                quote['distance_m'],
                                quote['delivery_fee'],
                                o['item_total']
                                + o['service_fee']
                                + quote['delivery_fee'],
                                o['id']
                            )
                        )

                    assert (
                        nxt != 'Delivered'
                        or d.get('cash_collected') is True
                    ), 'Confirm cash collection first'

                    c.execute(
                        '''
                        UPDATE orders
                        SET status=?,cash_collected=?
                        WHERE id=?
                        ''',
                        (
                            nxt,
                            o['total']
                            if nxt == 'Delivered' else 0,
                            o['id']
                        )
                    )

                    return self.send({'ok': True})

                # RESUME GPS TRACKING

                if (
                    path == '/api/tracking-resume'
                    and admin and post
                ):
                    c.execute('BEGIN IMMEDIATE')

                    o = c.execute(
                        'SELECT * FROM orders WHERE id=?',
                        (d['id'],)
                    ).fetchone()

                    assert (
                        o and o['tracking']
                        and o['status'] in (
                            'Driver accepted',
                            'Picked up',
                            'Out for delivery'
                        )
                    ), 'No active tracking'

                    c.execute(
                        '''
                        UPDATE orders
                        SET last_gps=NULL,last_gps_at=NULL,gps_gap=1
                        WHERE id=?
                        ''',
                        (o['id'],)
                    )

                    return self.send({'ok': True})

                # CUSTOMER PAYMENT

                if path == '/api/payment' and post:
                    c.execute('BEGIN IMMEDIATE')

                    o = c.execute(
                        'SELECT * FROM orders WHERE id=?',
                        (d['id'],)
                    ).fetchone()

                    assert (
                        o
                        and o['status'] == 'Delivered'
                        and o['payment_state'] == 'unpaid'
                    ), 'Payment unavailable'

                    method = d.get('method')

                    # ONLINE PAYMENT

                    if method in ('online', 'verify'):
                        assert (
                            u['role'] == 'customer'
                            and o['uid'] == u['id']
                        ), 'Customer access required'

                        if o['payment_link']:
                            link = razor(
                                'payment_links/'
                                + o['payment_link']
                            )

                            if link['status'] == 'paid':
                                assert (
                                    link['amount_paid'] == o['total']
                                    and link['currency'] == 'INR'
                                ), 'Payment amount mismatch'

                                c.execute(
                                    """
                                    UPDATE orders
                                    SET payment_state='paid',
                                        payment_method='online'
                                    WHERE id=?
                                    """,
                                    (o['id'],)
                                )

                                return self.send({
                                    'paid': True
                                })

                            assert (
                                link['status'] == 'created'
                            ), 'Payment link expired; contact store'

                        else:
                            assert (
                                method == 'online'
                            ), 'No online payment started'

                            link = razor(
                                'payment_links',
                                {
                                    'amount': o['total'],
                                    'currency': 'INR',
                                    'accept_partial': False,
                                    'description':
                                        'APPU order ' + str(o['id']),
                                    'notify': {
                                        'sms': False,
                                        'email': False
                                    }
                                }
                            )

                            c.execute(
                                """
                                UPDATE orders
                                SET payment_link=?,
                                    payment_method='online'
                                WHERE id=?
                                """,
                                (link['id'], o['id'])
                            )

                        return self.send({
                            'url': link['short_url'],
                            'paid': False
                        })

                    # CASH PAYMENT

                    if (
                        method == 'cash'
                        and u['role'] == 'customer'
                        and o['uid'] == u['id']
                    ):
                        assert not o['payment_link'], (
                            'Online payment started; verify it first'
                        )

                        c.execute(
                            """
                            UPDATE orders
                            SET payment_method='cash'
                            WHERE id=?
                            """,
                            (o['id'],)
                        )

                        return self.send({'ok': True})

                    # RIDER CASH CONFIRMATION

                    assert (
                        method == 'cash-confirm'
                        and u['role'] == 'driver'
                        and o['driver_id'] == u['id']
                    ), 'Only assigned rider can confirm cash'

                    assert not o['payment_link'], (
                        'Online payment started; verify it first'
                    )

                    c.execute(
                        """
                        UPDATE orders
                        SET payment_state='paid',
                            payment_method='cash',
                            cash_collected=total
                        WHERE id=?
                        """,
                        (o['id'],)
                    )

                    return self.send({'ok': True})

                # ADMIN CANCEL ACTIVE ORDER

                if admin and post and (
                    path == '/api/cancel-order'
                    or (
                        path == '/api/status'
                        and d.get('status') == 'Cancelled'
                    )
                ):
                    c.execute('BEGIN IMMEDIATE')

                    o = c.execute(
                        'SELECT * FROM orders WHERE id=?',
                        (d['id'],)
                    ).fetchone()

                    assert o, 'Order not found'

                    assert o['status'] not in (
                        'Delivered', 'Cancelled'
                    ), 'Order already completed or cancelled'

                    assert (
                        not o['payment_link']
                        and o['payment_state'] != 'paid'
                        and not o['cash_collected']
                    ), 'Resolve payment before cancellation'

                    restore = (
                        o['status'] in (
                            'New',
                            'Accepted',
                            'Preparing',
                            'Assigned',
                            'Driver accepted'
                        )
                        or d.get('restore_stock') is True
                    )

                    if restore:
                        for item in json.loads(o['items']):
                            if item.get('product_id') is not None:
                                c.execute(
                                    '''
                                    UPDATE products
                                    SET stock=stock+?
                                    WHERE id=?
                                    ''',
                                    (
                                        item['qty'],
                                        item['product_id']
                                    )
                                )

                    c.execute(
                        """
                        UPDATE orders
                        SET status='Cancelled',
                            driver_id=NULL,
                            last_gps=NULL,
                            last_gps_at=NULL,
                            payment_state='cancelled'
                        WHERE id=?
                        """,
                        (o['id'],)
                    )

                    c.commit()

                    return self.send({
                        'ok': True,
                        'stock_restored': restore
                    })

                # ADMIN ACCESS

                assert admin and post, 'Admin access required'

                # ADD OR EDIT PRODUCT

                if path == '/api/product':
                    name = d['name'].strip()
                    price = int(d['price'])
                    stock = int(d['stock'])
                    photo = d.get('photo', '')

                    assert (
                        name and price > 0
                        and stock >= 0
                        and d['unit'].strip()
                    ), 'Invalid product'

                    assert c.execute(
                        '''
                        SELECT 1 FROM categories
                        WHERE name=?
                        ''',
                        (d['category'],)
                    ).fetchone(), 'Invalid category'

                    assert (
                        not photo or re.fullmatch(
                            r'data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+',
                            photo
                        )
                    ), 'Invalid image'

                    vals = (
                        name,
                        d['category'],
                        price,
                        d['unit'],
                        stock,
                        photo
                    )

                    if d.get('id'):
                        c.execute(
                            '''
                            UPDATE products
                            SET name=?,category=?,price=?,
                                unit=?,stock=?,photo=?
                            WHERE id=?
                            ''',
                            (*vals, d['id'])
                        )

                    else:
                        c.execute(
                            '''
                            INSERT INTO products(
                                name,category,price,
                                unit,stock,photo
                            )
                            VALUES(?,?,?,?,?,?)
                            ''',
                            vals
                        )

                # DELETE PRODUCT

                elif path == '/api/delete':
                    c.execute(
                        'DELETE FROM products WHERE id=?',
                        (d['id'],)
                    )

                # ADD OR RENAME CATEGORY

                elif path == '/api/category':
                    name = d['name'].strip()

                    assert name, 'Name required'

                    if d.get('old'):
                        c.execute(
                            '''
                            UPDATE categories SET name=?
                            WHERE name=?
                            ''',
                            (name, d['old'])
                        )

                        c.execute(
                            '''
                            UPDATE products SET category=?
                            WHERE category=?
                            ''',
                            (name, d['old'])
                        )

                    else:
                        c.execute(
                            'INSERT INTO categories VALUES(?)',
                            (name,)
                        )

                # DELETE CATEGORY

                elif path == '/api/category-delete':
                    assert not c.execute(
                        '''
                        SELECT 1 FROM products
                        WHERE category=?
                        ''',
                        (d['name'],)
                    ).fetchone(), 'Remove products first'

                    c.execute(
                        'DELETE FROM categories WHERE name=?',
                        (d['name'],)
                    )

                # ADMIN ORDER STATUS

                elif path == '/api/status':
                    assert d['status'] in [
                        'New',
                        'Accepted',
                        'Preparing',
                        'Cancelled'
                    ], 'Invalid status'

                    r = c.execute(
                        """
                        UPDATE orders
                        SET status=?,driver_id=NULL
                        WHERE id=?
                        AND status IN (
                            'New',
                            'Accepted',
                            'Preparing',
                            'Assigned'
                        )
                        """,
                        (d['status'], d['id'])
                    )

                    assert r.rowcount, (
                        'Order cannot be changed after pickup'
                    )

                else:
                    return self.send(
                        {'error': 'Not found'}, 404
                    )

                return self.send({'ok': True})

        except sqlite3.IntegrityError:
            self.send(
                {'error': 'Already exists'}, 400
            )

        except (
            AssertionError,
            ValueError,
            KeyError,
            TypeError
        ) as e:
            self.send(
                {'error': str(e) or 'Invalid request'},
                400
            )

        except Exception as e:
            print(e, flush=True)

            self.send(
                {'error': 'Server error'}, 500
            )


# START WEBSITE

if __name__ == '__main__':
    print(
        'APPU SERVICE POINT SERVER STARTED',
        flush=True
    )

    print(
        'Customer, Admin and Rider portals ready',
        flush=True
    )

    ThreadingHTTPServer(
        (
            '0.0.0.0',
            int(os.environ.get('PORT', 8000))
        ),
        H
    ).serve_forever()
