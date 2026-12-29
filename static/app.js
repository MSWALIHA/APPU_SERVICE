const statusLabels = {
    'New': 'Order placed',
    'Accepted': 'Order confirmed',
    'Preparing': 'Packing your order',
    'Assigned': 'Rider assigned',
    'Driver accepted': 'Rider accepted',
    'Picked up': 'Order picked up',
    'Out for delivery': 'On the way',
    'Delivered': 'Delivered successfully',
    'Cancelled': 'Order cancelled'
};

const $ = id => document.getElementById(id);
const admin = location.pathname === '/admin';
const driver = location.pathname === '/driver';

const key = driver ? 'appuDriver' :
            admin ? 'appuAdmin' : 'appuCustomer';

let user = JSON.parse(localStorage.getItem(key) || 'null');
let catalog = {categories: [], products: []};
let cart = JSON.parse(localStorage.getItem('appuCart') || '{}');
let category = '';
let categoryPage = false;
function readCategoryPage(){const q=new URLSearchParams(location.search);categoryPage=q.has('category');category=q.get('category')||'';}
function openCategory(c){const u=new URL(location.href);u.searchParams.set('category',c);history.pushState({},'',u);readCategoryPage();search='';render();window.scrollTo(0,0);}
function categoryHome(){const u=new URL(location.href);u.searchParams.delete('category');history.pushState({},'',u);readCategoryPage();search='';render();window.scrollTo(0,0);}
if(!admin&&!driver){readCategoryPage();window.addEventListener('popstate',()=>{readCategoryPage();search='';render();window.scrollTo(0,0);});}
let search = '';
let tab = 'orders';
let orders = [];
let drivers = [];
let online = false;
let lastNew = null;

const icons = ['🍎','🥬','🛒','🍗','🥩','🐟','🥚'];

const esc = s => String(s ?? '').replace(/[&<>"']/g,
    c => ({
        '&':'&amp;',
        '<':'&lt;',
        '>':'&gt;',
        '"':'&quot;',
        "'":'&#39;'
    }[c])
);

const money = n => '₹' + (n / 100).toFixed(2);

document.body.classList.add(
    driver ? 'rider-theme' :
    admin ? 'admin-theme' : 'customer-theme'
);

async function api(path, data) {
    let r = await fetch('/api/' + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + (user?.token || '')
        },
        body: data === undefined ?
            undefined : JSON.stringify(data)
    });

    let j = await r.json();

    if (!r.ok) throw Error(j.error || 'Request failed');

    return j;
}

function toast(s) {
    $('toast').textContent = s;
    $('toast').style.display = 'block';

    setTimeout(() => {
        $('toast').style.display = 'none';
    }, 4000);
}

function modal(html) {
    $('modal').innerHTML = `
        <div class="row">
            <b>APPU / SERVICE POINT</b>
            <button class="secondary"
                onclick="$('modal').close()">✕</button>
        </div>
        ${html}
    `;

    if (!$('modal').open)
        $('modal').showModal();
}

function form(fn) {
    $('modal').querySelector('form').onsubmit = async e => {
        e.preventDefault();

        let b = e.submitter;
        b.disabled = true;

        try {
            await fn(
                Object.fromEntries(new FormData(e.target)),
                e.target
            );
        } catch (e) {
            toast(e.message);
        } finally {
            b.disabled = false;
        }
    };
}

/* LOGIN AND REGISTRATION */

function auth(register = false) {
    modal(`
        <h2>${register ? 'Create your account' :
            (admin || driver) ? 'Staff sign in' :
            'Welcome back'}</h2>

        <form>
            ${register ? `
                <label>Name
                    <input name="name" required>
                </label>
            ` : ''}

            <label>
                ${admin ? 'Admin username' : 'Mobile number'}
                <input name="phone" required>
            </label>

            <label>Password
                <input type="password" name="password" required>
            </label>

            <button>Continue</button>
        </form>

        ${(admin || driver) ? '' : `
            <p>
                <a href="#" onclick="auth(${!register});return false">
                    ${register ? 'Already registered? Login' :
                        'New customer? Register'}
                </a>
            </p>
        `}
    `);

    form(async d => {
        let u = await api(register ? 'register' : 'login', d);

        if (u.role !== (
            driver ? 'driver' :
            admin ? 'admin' : 'customer'
        )) throw Error('Use the correct portal');

        user = u;

        localStorage.setItem(key, JSON.stringify(u));

        $('modal').close();

        await refresh();
    });
}

async function logout() {
    if (driver) stopRiderWatch();
    try {
        await api('logout', {});
    } catch {}

    user = null;
    orders = [];
    lastNew = null;

    localStorage.removeItem(key);

    render();
}

function password() {
    modal(`
        <h2>Change password</h2>
        <form>
            <label>Current password
                <input name="old" type="password" required>
            </label>
            <label>New password
                <input name="new" type="password"
                    minlength="8" required>
            </label>
            <button>Save password</button>
        </form>
    `);

    form(async d => {
        await api('password', d);
        $('modal').close();
        toast('Password changed');
    });
}

/* NAVIGATION */

function nav() {
    if (driver) {
        $('nav').innerHTML = user ? `
            <button class="secondary"
                onclick="password()">Password</button>
            <button onclick="logout()">Logout</button>
        ` : '<a href="/">Store</a>';

        return;
    }

    $('nav').innerHTML = admin ? (
        user ? `
            <button class="secondary"
                onclick="password()">Password</button>
            <button onclick="logout()">Logout</button>
        ` : '<a href="/">Customer store</a>'
    ) : `
        ${user ? `
            <button class="secondary"
                onclick="historyOrders()">My orders</button>
            <button class="secondary"
                onclick="logout()">Logout</button>
        ` : `
            <button class="secondary"
                onclick="auth()">Login / Register</button>
        `}

        <button onclick="showCart()">
            Cart · ${Object.values(cart).reduce((a,b)=>a+b,0)}
        </button>
    `;
}

/* CUSTOMER WEBSITE */

function render() {
    nav();

    if (driver) return renderDriver();
    if (admin) return renderAdmin();

    if(categoryPage){
        $('main').innerHTML=`<section style="padding:18px 0"><button class="secondary" onclick="categoryHome()">‹ Back to categories</button><h1 style="margin:18px 0 6px">${esc(category||'All products')}</h1><p class="muted">${catalog.products.filter(p=>!category||p.category===category).length} products · Fresh from your neighbourhood</p></section><input class="search" placeholder="Search this category…" value="${esc(search)}" oninput="search=this.value;products()"><div id="products"></div>`;
        products();return;
    }
    $('main').innerHTML = `
        <section class="hero grocery-hero">
            <div class="eyebrow">
                YOUR NEIGHBOURHOOD STORE · DAVANAGERE
            </div>

            <h1>Fresh finds.<br>Right to your door.</h1>

            <p>
                Daily essentials, fresh produce and more
                from Appu Service Point.
            </p>

            <span class="pill">
                Pay after delivery
            </span>
        </section>

        <input class="search"
            placeholder="Search your daily essentials…"
            value="${esc(search)}"
            oninput="search=this.value;products()">

        <div class="row">
            <h2>Shop by category</h2>
            <button class="secondary"
                onclick="openCategory('')">View all</button>
        </div>

        <div class="grid">
            ${catalog.categories.map((c,i)=>`
                <button class="tile ${category===c?'active':''}"
                    data-cat="${esc(c)}"
                    onclick="openCategory(this.dataset.cat)">

                    <span>${icons[i] || '🛍️'}</span>
                    ${esc(c)}

                    <small>
                        ${catalog.products.filter(
                            p=>p.category===c
                        ).length} items
                    </small>
                </button>
            `).join('')}
        </div>

        <h2>Explore the store</h2>

        <div id="products"></div>

        <h2>Local service, made simple</h2>

        <div class="panel">
            📍 Stop Saraswati Nagar, Davanagere

            <p class="muted">
                Shop from your neighbourhood and pay
                when your order arrives.
            </p>

            <a href="tel:6363917007">
                Contact us: 6363917007
            </a>
        </div>
    `;

    products();
}

function products() {
    let ps = catalog.products.filter(p =>
        (!category || p.category === category) &&
        p.name.toLowerCase().includes(search.toLowerCase())
    );

    $('products').innerHTML = ps.length ? `
        <div class="grid">
            ${ps.map(p=>`
                <article class="product">

                    ${p.photo ? `
                        <img src="${esc(p.photo)}"
                            alt="${esc(p.name)}">
                    ` : '<div class="placeholder">🛍️</div>'}

                    <h3>${esc(p.name)}</h3>
                    <p class="muted">${esc(p.unit)}</p>

                    <div class="row">
                        <span class="price">${money(p.price)}</span>

                        <button ${p.stock?'':'disabled'}
                            onclick="add(${p.id})">
                            ${p.stock?'ADD':'Sold out'}
                        </button>
                    </div>
                </article>
            `).join('')}
        </div>
    ` : `
        <div class="empty">
            <div style="font-size:40px">🌱</div>
            <strong>Fresh arrivals coming soon</strong>
            <p class="muted">
                Products will appear here when the store adds them.
            </p>
        </div>
    `;
}

/* SHOPPING CART */

function add(id) {
    let p = catalog.products.find(p=>p.id===id);

    if (!p) return;

    if ((cart[id] || 0) >= p.stock)
        return toast('Available stock reached');

    cart[id] = (cart[id] || 0) + 1;

    saveCart();
    toast('Added to cart');
}

function saveCart() {
    localStorage.setItem('appuCart', JSON.stringify(cart));
    nav();
}

function qty(id,n) {
    let p = catalog.products.find(p=>p.id===id);

    if (n > 0 && (!p || (cart[id]||0) >= p.stock))
        return toast('Available stock reached');

    cart[id] = (cart[id] || 0) + n;

    if (cart[id] <= 0) delete cart[id];

    saveCart();
    showCart();
}

function showCart() {
    let ps = catalog.products.filter(p=>cart[p.id]);

    modal(`
        <h2>Your basket</h2>

        ${ps.map(p=>`
            <div class="panel row">
                <div>
                    <b>${esc(p.name)}</b>
                    <div>
                        ${money(p.price)} / ${esc(p.unit)}
                    </div>
                </div>

                <div>
                    <button class="secondary"
                        onclick="qty(${p.id},-1)">−</button>

                    ${cart[p.id]}

                    <button class="secondary"
                        ${cart[p.id]>=p.stock?'disabled':''}
                        onclick="qty(${p.id},1)">+</button>
                </div>
            </div>
        `).join('') || '<p>Your basket is empty.</p>'}

        <h3>
            Item total
            ${money(ps.reduce(
                (s,p)=>s+p.price*cart[p.id],0
            ))}
        </h3>

        <button ${ps.length?'':'disabled'}
            onclick="checkout()">
            Proceed to checkout
        </button>
    `);
}

/* CUSTOMER CHECKOUT */

function checkout() {
    if (!user) return auth();

    let amount = catalog.products.reduce(
        (a,p)=>a+p.price*(cart[p.id]||0),0
    );

    modal(`
        <h2>Delivery details</h2>

        <form>
            <label>Full delivery address
                <textarea name="address" required
                    placeholder="House number, street, landmark, area, PIN"></textarea>
            </label>

            <input type="hidden"
                name="location" id="deliveryGps">

            <button type="button" class="secondary"
                onclick="window.captureDeliveryLocation()">
                📍 Use current location
            </button>

            <p id="gpsMessage" role="status" class="muted">
                Enable location to set your delivery point.
            </p>

            <div class="bill">
                <div class="row">
                    Item amount
                    <b>${money(amount)}</b>
                </div>

                <div class="row">
                    Service charge
                    <b>₹20.00</b>
                </div>

                <div class="row">
                    Delivery charge
                    <b>Pending</b>
                </div>

                <div class="row billtotal">
                    Total payable
                    <b>After delivery</b>
                </div>
            </div>

            <p class="muted">
                Your final payable amount will be calculated
                automatically once your order is delivered.
            </p>

            <button id="placeOrder" disabled>
                Place order
            </button>
        </form>
    `);

    form(async d => {
        if (!d.location)
            throw Error('Set delivery location first');

        d.items = Object.fromEntries(
            Object.entries(cart).filter(([id]) =>
                catalog.products.some(p=>p.id==id)
            )
        );

        await api('order', d);

        cart = {};

        saveCart();

        $('modal').close();

        await refresh();
        await historyOrders();

        toast('Order placed successfully');
    });
}

/* CUSTOMER LOCATION */

function locate() {
    return new Promise((resolve,reject) => {

        if (!window.isSecureContext || !navigator.geolocation)
            return reject(
                Error('Location requires HTTPS and a supported browser')
            );

        navigator.geolocation.getCurrentPosition(

            p => resolve(
                p.coords.latitude.toFixed(6) + ',' +
                p.coords.longitude.toFixed(6)
            ),

            e => reject(Error(
                e.code===1 ?
                    'Allow location in browser and device settings, then retry.' :
                e.code===3 ?
                    'Location timed out. Try outdoors or near a window.' :
                    'Enable device location and retry.'
            )),

            {
                enableHighAccuracy:true,
                timeout:25000,
                maximumAge:0
            }
        );
    });
}

async function captureDeliveryLocation() {
    let f = $('deliveryGps');
    let m = $('gpsMessage');

    f.value = '';
    $('placeOrder').disabled = true;
    m.textContent = 'Finding your location…';

    try {
        let loc = await locate();

        if ($('deliveryGps') !== f) return;

        f.value = loc;
        m.textContent = 'Delivery location saved ✓';
        $('placeOrder').disabled = false;

    } catch(e) {
        if ($('deliveryGps') === f)
            m.textContent = e.message;
    }
}

/* ORDER PRODUCT DETAILS */

function orderItems(o) {
    return JSON.parse(o.items).map(i => {

        let p = catalog.products.find(
            p=>p.id===i.product_id
        ) || catalog.products.find(
            p=>p.name===i.name
        );

        return `
            <div class="orderitem">

                ${p?.photo ? `
                    <img src="${esc(p.photo)}" alt="">
                ` : '<div class="itemicon">🛍️</div>'}

                <div>
                    <b>${esc(i.name)}</b>

                    <small>
                        ${i.qty} pack${i.qty===1?'':'s'}
                        · ${esc(i.unit||'unit')} each
                    </small>

                    <small>${money(i.price)} per pack</small>
                </div>

                <strong>${money(i.price*i.qty)}</strong>
            </div>
        `;
    }).join('');
}

/* BILL DETAILS */

function billHTML(o) {
    let pending = o.fee_state === 'pending';

    return `
        <div class="bill">
            <div class="row">
                Item amount
                <b>${money(o.item_total ??
                    (o.total -
                    (o.delivery_fee||0) -
                    (o.service_fee||0)))}</b>
            </div>

            <div class="row">
                Service charge
                <b>${money(o.service_fee||0)}</b>
            </div>

            <div class="row">
                Delivery charge
                <b>${pending?'Pending':
                    money(o.delivery_fee||0)}</b>
            </div>

            <div class="row billtotal">
                Total payable
                <b>${pending?'After delivery':
                    money(o.total)}</b>
            </div>
        </div>

        ${pending ? `
            <p class="muted">
                Your final payable amount will be calculated
                once your order is delivered.
            </p>
        ` : ''}
    `;
}

/* PAYMENT OPTIONS */

function paymentHTML(o,staff) {

    if (!o.tracking || o.status !== 'Delivered')
        return '';

    return `
        <div class="payment-box">

            <h3>
                ${o.payment_state==='paid' ?
                    '✓ Payment received' : 'Payment due'}
            </h3>

            <strong>${money(o.total)}</strong>

            ${!staff && o.payment_state==='unpaid' ? `

                <button onclick="chooseCash(${o.id})">
                    💵 Pay cash
                </button>

                <button onclick="onlinePay(${o.id})">
                    💳 Pay online
                </button>

                <button class="secondary"
                    onclick="onlinePay(${o.id},true)">
                    Check online payment
                </button>

            ` : ''}

            ${o.payment_method==='cash' &&
                o.payment_state==='unpaid' ? `
                <p>Awaiting rider cash confirmation</p>
            ` : ''}

        </div>
    `;
}

async function chooseCash(id) {
    try {
        await api('payment', {
            id,
            method:'cash'
        });

        await historyOrders();

        toast('Pay cash to your rider');

    } catch(e) {
        toast(e.message);
    }
}

async function onlinePay(id,verify=false) {
    try {
        let r = await api('payment',{
            id,
            method:verify?'verify':'online'
        });

        if (r.paid) {
            await historyOrders();
            toast('Payment verified successfully');

        } else if (verify) {
            toast('Payment not received yet');

        } else if (r.url) {
            location.href = r.url;
        }

    } catch(e) {
        toast(e.message);
    }
}

async function cashConfirm(id) {
    if (confirm('Confirm full cash amount received?')) {

        await action('payment',{
            id,
            method:'cash-confirm'
        });
    }
}

/* CUSTOMER ORDER HISTORY */

function orderHTML(o,staff) {

    let steps = [
        'New',
        'Accepted',
        'Preparing',
        'Assigned',
        'Driver accepted',
        'Picked up',
        'Out for delivery',
        'Delivered'
    ];

    let idx = steps.indexOf(o.status);

    let date = new Date(
        o.created.replace(' ','T')+'Z'
    );

    return `
        <article class="panel order premiumorder">

            <div class="row">
                <div>
                    <small class="muted">
                        ORDER ${String(o.id).padStart(4,'0')}
                    </small>

                    <h3>
                        ${esc(statusLabels[o.status]||o.status)}
                    </h3>
                </div>

                <span class="pill">
                    ${o.status==='Delivered'?'Delivered':
                        o.status==='Cancelled'?'Cancelled':
                        'In progress'}
                </span>
            </div>

            <small class="muted">
                ${esc(date.toLocaleString('en-IN',{
                    timeZone:'Asia/Kolkata',
                    dateStyle:'medium',
                    timeStyle:'short'
                }))}
            </small>

            ${o.status==='Cancelled'?'':`
                <div class="track">
                    ${[
                        ['Placed',0],
                        ['Packing',2],
                        ['Rider ready',4],
                        ['On the way',6],
                        ['Delivered',7]
                    ].map(([label,n])=>`
                        <div class="${idx>=n?'done':''}">
                            <i></i>
                            <small>${label}</small>
                        </div>
                    `).join('')}
                </div>
            `}

            ${staff?`
                <p>
                    <b>${esc(o.customer)}</b>
                    · ${esc(o.phone)}
                    <br>${esc(o.address)}
                </p>

                ${o.location?`
                    <a target="_blank" rel="noopener"
                        href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.location)}">
                        Open location in Maps
                    </a>
                `:''}
            `:''}

            <div class="orderitems">
                ${orderItems(o)}
            </div>

            ${billHTML(o)}
            ${o.gps_gap?'<p>Delivery distance includes estimated segments due to GPS interruption.</p>':''}
            ${paymentHTML(o,staff)}

            ${staff && o.tracking &&
                ['Driver accepted','Picked up','Out for delivery']
                    .includes(o.status) ? `

                <button class="secondary"
                    onclick="resumeTracking(${o.id})">
                    Resume GPS after interruption
                </button>

            `:''}

            ${staff?`
                <select onchange="statusOrder(${o.id},this.value)">
                    ${[...new Set([
                        o.status,
                        'New',
                        'Accepted',
                        'Preparing',
                        'Cancelled'
                    ])].map(s=>`
                        <option value="${esc(s)}"
                            ${s===o.status?'selected':''}>
                            ${esc(statusLabels[s]||s)}
                        </option>
                    `).join('')}
                </select>

                ${assignmentHTML(o)}
            `:''}

        </article>
    `;
}

async function historyOrders() {
    try {
        let o = await api('orders');

        modal(`
            <h2>My orders</h2>
            <div id="liveOrders">
                ${o.map(x=>orderHTML(x,false)).join('') ||
                    '<p>No orders yet.</p>'}
            </div>
        `);

    } catch(e) {
        toast(e.message);
    }
}

setInterval(async()=>{
    let el = $('liveOrders');

    if (!el || !$('modal').open || !user)
        return;

    try {
        let o = await api('orders');

        if ($('liveOrders')===el) {
            el.innerHTML = o.map(
                x=>orderHTML(x,false)
            ).join('') || '<p>No orders yet.</p>';
        }

    } catch {}
},4000);

/* ADMIN DASHBOARD */

function renderAdmin() {

    if (!user) {
        $('main').innerHTML = `
            <section class="hero">
                <div class="eyebrow">STAFF ACCESS</div>

                <h1>Manage your store.</h1>

                <p>
                    Products, inventory and customer orders
                    in one place.
                </p>

                <button onclick="auth()">
                    Sign in to dashboard
                </button>
            </section>
        `;

        return;
    }

    let n = orders.filter(o=>o.status==='New').length;

    $('main').innerHTML = `
        <section class="hero">
            <div class="eyebrow">STORE OPERATIONS</div>
            <h1>Admin dashboard</h1>
            <p>Manage your entire store in one place.</p>
            <span class="pill">🔔 ${n} new orders</span>
        </section>

        <div class="metrics">

            <div class="panel">
                New orders <b>${n}</b>
            </div>

            <div class="panel">
                Products <b>${catalog.products.length}</b>
            </div>

            <div class="panel">
                Total orders <b>${orders.length}</b>
            </div>

            <div class="panel">
                Delivered order value
                <b>${money(orders.filter(
                    o=>o.status==='Delivered'
                ).reduce((a,o)=>a+o.total,0))}</b>
            </div>

        </div>

        <h2>Manage store</h2>

        <div class="row" style="justify-content:flex-start">
            ${['orders','products','categories','drivers'].map(t=>`
                <button class="${tab===t?'':'secondary'}"
                    onclick="tab='${t}';renderAdmin()">
                    ${t==='drivers'?'Riders':
                        t[0].toUpperCase()+t.slice(1)}
                </button>
            `).join('')}
        </div>

        <div id="adminbody"></div>
    `;

    $('adminbody').innerHTML =

        tab==='drivers' ? driverAdminHTML() :

        tab==='orders' ? `
            <h2>Incoming orders</h2>

            ${orders.map(o=>orderHTML(o,true)).join('') ||
                '<div class="empty">No orders yet.</div>'}

        ` : tab==='products' ? `

            <div class="row">
                <h2>Inventory</h2>
                <button onclick="editProduct()">
                    + Add product
                </button>
            </div>

            <div class="grid">
                ${catalog.products.map(p=>`
                    <div class="product">

                        ${p.photo?`
                            <img src="${esc(p.photo)}">
                        `:''}

                        <h3>${esc(p.name)}</h3>

                        <p>
                            ${esc(p.category)}
                            · ${money(p.price)}
                            / ${esc(p.unit)}
                            · Stock ${p.stock}
                        </p>

                        <button onclick="editProduct(${p.id})">
                            Edit
                        </button>

                        <button class="danger"
                            onclick="removeProduct(${p.id})">
                            Delete
                        </button>
                    </div>
                `).join('')}
            </div>

        ` : `

            <div class="row">
                <h2>Categories</h2>
                <button onclick="editCategory()">
                    + Add category
                </button>
            </div>

            ${catalog.categories.map(c=>`
                <div class="panel row">
                    <b>${esc(c)}</b>

                    <div>
                        <button data-cat="${esc(c)}"
                            onclick="editCategory(this.dataset.cat)">
                            Rename
                        </button>

                        <button class="danger"
                            data-cat="${esc(c)}"
                            onclick="removeCategory(this.dataset.cat)">
                            Delete
                        </button>
                    </div>
                </div>
            `).join('')}
        `;
}

/* PRODUCT MANAGEMENT */

function editProduct(id) {

    let p = catalog.products.find(p=>p.id===id)||{};

    modal(`
        <h2>${id?'Edit':'Add'} product</h2>

        <form>
            <label>Product name
                <input name="name" required
                    value="${esc(p.name)}">
            </label>

            <label>Category
                <select name="category">
                    ${catalog.categories.map(c=>`
                        <option ${c===p.category?'selected':''}>
                            ${esc(c)}
                        </option>
                    `).join('')}
                </select>
            </label>

            <label>Price in rupees
                <input name="price" type="number"
                    min="0.01" step="0.01" required
                    value="${p.price?p.price/100:''}">
            </label>

            <label>Unit (1 kg, 500 g, 6 pcs)
                <input name="unit" required
                    value="${esc(p.unit)}">
            </label>

            <label>Stock quantity
                <input name="stock" type="number"
                    min="0" required value="${p.stock??0}">
            </label>

            <label>Product photo (maximum 1.5 MB)
                <input name="photo" type="file"
                    accept="image/jpeg,image/png,image/webp">
            </label>

            <button>Save product</button>
        </form>
    `);

    form(async(d,f)=>{

        let file = f.elements.photo.files[0];

        d.photo = p.photo||'';

        if (file) {
            if (file.size>1500000)
                throw Error('Image too large');

            d.photo = await new Promise((res,rej)=>{
                let r = new FileReader();

                r.onload = ()=>res(r.result);
                r.onerror = rej;

                r.readAsDataURL(file);
            });
        }

        d.price = Math.round(Number(d.price)*100);
        d.id = id;

        await api('product',d);

        $('modal').close();

        await refresh();

        toast('Product saved');
    });
}

async function action(path,d) {
    try {
        await api(path,d);
        await refresh();
        toast('Saved');

    } catch(e) {
        toast(e.message);
    }
}

function removeProduct(id) {
    if (confirm('Delete this product?'))
        action('delete',{id});
}

/* CATEGORY MANAGEMENT */

function editCategory(old='') {

    modal(`
        <h2>${old?'Rename':'Add'} category</h2>

        <form>
            <label>Category name
                <input name="name" required
                    value="${esc(old)}">
            </label>

            <button>Save</button>
        </form>
    `);

    form(async d=>{
        await api('category',{...d,old});

        $('modal').close();

        await refresh();
    });
}

function removeCategory(name) {
    if (confirm('Delete this empty category?'))
        action('category-delete',{name});
}

function statusOrder(id,status) {
    action('status',{id,status});
}

/* RIDER MANAGEMENT */

function assignmentHTML(o) {

    let assigned = drivers.find(
        d=>d.id===o.driver_id
    );

    return `
        <p class="muted">
            Rider: ${esc(assigned?.name||'Not assigned')}
        </p>

        ${['Accepted','Preparing','Assigned']
            .includes(o.status)?`

            <select id="assign${o.id}">
                <option value="">Choose rider</option>

                ${drivers.map(d=>`
                    <option value="${d.id}"
                        ${d.id===o.driver_id?'selected':''}>
                        ${esc(d.name)}
                        · ${d.online?'Online':'Offline'}
                    </option>
                `).join('')}
            </select>

            <button onclick="assignDriver(${o.id})">
                Assign rider
            </button>

        `:''}
    `;
}

function assignDriver(id) {

    let driver_id = Number($('assign'+id).value);

    if (!driver_id)
        return toast('Choose a rider');

    action('assign',{id,driver_id});
}

function driverAdminHTML() {
    return `
        <div class="row">
            <h2>Delivery team</h2>
            <button onclick="createDriver()">
                + Add rider
            </button>
        </div>

        ${drivers.map(d=>`
            <div class="panel row">
                <div>
                    <b>${esc(d.name)}</b>
                    <p>${esc(d.phone)}</p>
                </div>

                <span class="pill">
                    ${d.online?'Online':'Offline'}
                </span>
            </div>
        `).join('') ||
            '<div class="empty">No riders yet.</div>'}
    `;
}

function createDriver() {

    modal(`
        <h2>Add delivery partner</h2>

        <form>
            <label>Name
                <input name="name" required>
            </label>

            <label>Mobile
                <input name="phone"
                    pattern="[0-9]{10}" required>
            </label>

            <label>Temporary password
                <input name="password" type="password"
                    minlength="10" required>
            </label>

            <button>Create rider</button>
        </form>
    `);

    form(async d=>{
        await api('driver-create',d);

        $('modal').close();

        await refresh();

        toast('Rider created');
    });
}

/* RIDER DASHBOARD */

function renderDriver() {

    if (!user) {
        $('main').innerHTML = `
            <section class="hero rider-hero">

                <div class="eyebrow">
                    APPU RIDER · DELIVERY PARTNER
                </div>

                <h1>Ready to ride?</h1>

                <p>
                    Deliver happiness to every doorstep.
                </p>

                <button onclick="auth()">
                    Rider sign in
                </button>
            </section>
        `;

        return;
    }

    let active = orders.filter(o=>
        !['Delivered','Cancelled'].includes(o.status)
    );

    let done = orders.filter(o=>
        o.status==='Delivered'
    );

    $('main').innerHTML = `
        <section class="hero rider-hero">

            <div class="eyebrow">DELIVERY PARTNER</div>

            <h1>Hi, ${esc(user.name)}</h1>

            <p>Your journey. Your earnings.</p>

            <button onclick="toggleDuty()">
                ${online?'● Online — Go offline':
                    '○ Offline — Go online'}
            </button>

        </section>

        <div class="metrics">

            <div class="panel">
                Active orders
                <b>${active.length}</b>
            </div>

            <div class="panel">
                Delivered
                <b>${done.length}</b>
            </div>

            <div class="panel">
                Delivery earnings
                <b>${money(done.reduce(
                    (s,o)=>s+(o.delivery_fee||0),0
                ))}</b>
            </div>

            <div class="panel">
                Cash collected
                <b>${money(done.reduce(
                    (s,o)=>s+(o.cash_collected||0),0
                ))}</b>
            </div>

        </div>

        <h2>Your deliveries</h2>

        ${active.map(driverCard).join('') ||
            '<div class="empty">Waiting for assigned orders</div>'}

        <h2>Delivery history</h2>

        ${done.map(o=>`
            <div class="panel order">

                <h3>Order ${o.id} · Delivered</h3>

                ${billHTML(o)}
                ${o.gps_gap?'<p>GPS interrupted: distance includes estimated segments.</p>':''}
                ${paymentHTML(o,true)}

                ${o.payment_state==='unpaid'?`
                    <button onclick="cashConfirm(${o.id})">
                        Confirm cash received
                    </button>
                `:''}

            </div>
        `).join('') ||
            '<p>No completed deliveries.</p>'}
    `;
}

async function toggleDuty() {
    try {
        online = (
            await api('driver-state',{online:!online})
        ).online;

        render();

    } catch(e) {
        toast(e.message);
    }
}

/* RIDER DELIVERY CARD */

function driverCard(o) {

    let next = {
        'Assigned':'Driver accepted',
        'Driver accepted':o.tracking?'Out for delivery':'Picked up',
        'Picked up':'Out for delivery',
        'Out for delivery':'Delivered'
    }[o.status];

    return `
        <div class="panel order">

            <div class="row">
                <b>Order ${o.id}</b>

                <span class="pill">
                    ${esc(statusLabels[o.status]||o.status)}
                </span>
            </div>

            <p>
                <b>Pickup:</b> Collect ordered products
            </p>

            <h3>${esc(o.customer)}</h3>

            <p>${esc(o.address)}</p>

            <div class="row">

                <a href="tel:${esc(o.phone)}">
                    Call customer
                </a>

                <a target="_blank" rel="noopener"
                    href="#" onclick="openRiderNavigation(${o.id});return false">
                    Navigate ↗
                </a>

            </div>

            <div class="orderitems">
                ${orderItems(o)}
            </div>

            ${billHTML(o)}

            ${o.tracking?`
                <div class="journey">

                    <h3>🛵 Live journey</h3>

                    <strong>
                        ${((o.distance_m||0)/1000).toFixed(2)} km
                    </strong>

                    <p>Keep this page open and GPS enabled.</p>
                    ${o.gps_gap?'<p>GPS interruption: distance includes an estimated straight-line segment.</p>':''}

                </div>
            `:''}

            <p>
                Delivery earnings:

                <b>
                    ${o.fee_state==='pending'?'Pending':
                        money(o.delivery_fee||0)}
                </b>
            </p>

            ${next?`
                <button onclick="driverStep(${o.id},'${next}')">

                    ${next==='Delivered'?
                        (o.tracking?
                            'Complete delivery & generate bill':
                            'Confirm cash & delivery'):

                        next==='Driver accepted'?
                            'Accept delivery':

                        next==='Picked up'?
                            'Confirm pickup':

                            'Start delivery'}

                </button>
            `:''}

        </div>
    `;
}

/* LIVE GPS TRACKING */
let riderWatch = null, riderFix = null, riderToken = null;
let riderError = '', riderAction = false, riderTick = false;
let riderWork = Promise.resolve(), lastSent = 0;
const ridingStatuses = ['Picked up','Out for delivery'];
let riderBuffer = [];
let riderOrder = null;
function stopRiderWatch() {
    if (riderWatch !== null) navigator.geolocation.clearWatch(riderWatch);
    riderWatch = null; riderFix = null; riderToken = null; lastSent = 0; riderBuffer = []; riderOrder = null;
}
function startRiderWatch() {
    if (!navigator.geolocation || !window.isSecureContext) throw Error('GPS requires HTTPS and location permission');
    if (riderWatch !== null && riderToken === user?.token) return;
    if(riderToken!==user?.token) stopRiderWatch(); riderToken = user?.token; riderError = '';
    riderWatch = navigator.geolocation.watchPosition(p => {
        const c = p.coords;
        if (c.accuracy > 0 && c.accuracy <= 25 && Date.now()-p.timestamp <= 10000 && deliveryArea(c.latitude,c.longitude)) {
            riderFix = {location:c.latitude.toFixed(7)+','+c.longitude.toFixed(7),accuracy:c.accuracy,timestamp:p.timestamp};
            riderError = '';
            if(riderOrder !== null && (!riderBuffer.length || p.timestamp > riderBuffer[riderBuffer.length-1].timestamp) && p.timestamp > lastSent) riderBuffer.push({...riderFix});
        } else { riderError = 'Waiting for accurate GPS inside delivery area'; }
    }, e => {
        riderError = e.code===1 ? 'Allow precise location permission' : 'Waiting for GPS signal';
        if(e.code===1 && riderWatch!==null) {navigator.geolocation.clearWatch(riderWatch); riderWatch=null;}
    }, {enableHighAccuracy:true,maximumAge:0,timeout:25000});
}
async function freshRiderFix(after=0) {
    startRiderWatch();
    const deadline=Date.now()+30000;
    while(Date.now()<deadline) {
        if(!user || riderToken!==user.token) throw Error(riderError || 'GPS session ended');
        if(riderFix && riderFix.timestamp>=after && Date.now()-riderFix.timestamp<=5000) return {...riderFix};
        await new Promise(r=>setTimeout(r,250));
    }
    throw Error(riderError || 'GPS signal unavailable. Move outdoors and retry.');
}
function queueRiderWork(fn) {
    const job=riderWork.then(fn); riderWork=job.catch(()=>{}); return job;
}
async function flushRider(id, until=Infinity) {
    const limit=riderBuffer.length;
    for(let i=0;i<limit && riderBuffer.length && riderBuffer[0].timestamp <= until;i++) {
        const fix=riderBuffer[0];
        const result=await api('driver-step',{id,status:'GPS',...fix});
        riderBuffer.shift(); lastSent=fix.timestamp;
        const current=orders.find(x=>x.id===id);
        if(current) {current.distance_m=result.distance_m; current.gps_gap=result.gps_gap;}
    }
}
async function trackJourney() {
    if(!driver || riderAction || riderTick) return;
    const o=user && orders.find(x=>x.tracking && ridingStatuses.includes(x.status));
    if(!o) {stopRiderWatch(); releaseRiderAwake(); return;}
    riderTick=true;
    try {
        if(riderOrder!==o.id) stopRiderWatch();
        startRiderWatch(); riderOrder=o.id; keepRiderAwake();
        await queueRiderWork(async()=>{
            if(!user || riderAction) return;
            await flushRider(o.id);
            renderDriver();
        });
    } catch(e) {toast('GPS: '+e.message);}
    finally {riderTick=false;}
}
setInterval(trackJourney,5000);
/* RIDER ORDER STATUS */
async function driverStep(id,status) {
    if(riderAction || !user) return;
    const o=orders.find(x=>x.id===id);
    if(!o) return;
    if(status==='Delivered' && !confirm(o.tracking?'Confirm products handed over and calculate final bill?':'Confirm delivery and cash received?')) return;
    riderAction=true;
    try {
        await queueRiderWork(async()=>{
            const data={id,status,cash_collected:!o.tracking && status==='Delivered'};
            let fix;
            if(o.tracking && ['Out for delivery','Delivered'].includes(status)) {
                toast('Getting accurate rider GPS…');
                fix=await freshRiderFix(Date.now());
                if(status==='Delivered') await flushRider(id,fix.timestamp);
                Object.assign(data,fix);
            } else if(!o.tracking && status==='Driver accepted' && o.fee_state==='pending') data.location=await locate();
            await api('driver-step',data);
            const current=orders.find(x=>x.id===id);
            if(current) current.status=status;
            if(status==='Delivered') {stopRiderWatch(); releaseRiderAwake();}
            if(status==='Out for delivery' && fix) {riderOrder=id; lastSent=fix.timestamp; riderBuffer=[]; await keepRiderAwake();}
            await refresh();
            toast(status==='Delivered'?'Delivery completed. Final bill generated.':'Delivery status updated');
        });
    } catch(e) {toast(e.message);}
    finally {riderAction=false;}
}

function resumeTracking(id) {

    if (confirm(
        'Resume GPS tracking? Missing distance will not be charged.'
    )) {

        action('tracking-resume',{id});
    }
}

/* AUTOMATIC REFRESH */

async function refresh() {

    try {
        catalog = await api('catalog');

        if ((admin||driver) && user) {

            orders = await api('orders');

            if (admin)
                drivers = await api('drivers');

            if (driver)
                online = (await api('driver-state')).online;

            let ids = orders.filter(o=>
                o.status===(driver?'Assigned':'New')
            ).map(o=>o.id);

            if (
                lastNew &&
                ids.some(id=>!lastNew.includes(id))
            ) {

                toast(driver?
                    '🔔 New delivery assigned!':
                    '🔔 New customer order received!');
            }

            lastNew = ids;
        }

        render();

    } catch(e) {

        toast(e.message);

        if (e.message==='Please log in') {
            user = null;
            localStorage.removeItem(key);
            render();
        }
    }
}

setInterval(async()=>{

    if ($('modal').open && !$('riderRouteMap') && !admin && !driver) return;

    try {
        let next = await api('catalog');

        if ((admin||driver) && user) {

            let o = await api('orders');

            let ids = o.filter(x=>
                x.status===(driver?'Assigned':'New')
            ).map(x=>x.id);

            if (
                lastNew &&
                ids.some(id=>!lastNew.includes(id))
            ) {

                toast(driver?
                    '🔔 New delivery assigned!':
                    '🔔 New customer order received!');
            }

            lastNew = ids;

            if (
                JSON.stringify(o)!==JSON.stringify(orders) ||
                JSON.stringify(next)!==JSON.stringify(catalog)
            ) {

                orders = o;
                catalog = next;

                if (admin)
                    drivers = await api('drivers');

                render();
            }

        } else if (
            JSON.stringify(next)!==JSON.stringify(catalog)
        ) {

            catalog = next;
            render();
        }

    } catch {}
},4000);

/* START WEBSITE */

refresh();

/* APPU SERVICE POINT — END */


/* APPU PRECISE LOCATION UPDATE */

let preciseMap = null;
let precisePin = null;
let locationRequest = 0;
let detectedAddress = '';
let addressRequest = 0;

function deliveryArea(lat,lon) {

    return distanceBetween(
        14.4644,75.9218,lat,lon
    ) <= 15000;
}

function distanceBetween(a,b,c,d) {

    const rad = x => x*Math.PI/180;

    let h =
        Math.sin(rad(c-a)/2)**2 +
        Math.cos(rad(a))*Math.cos(rad(c))*
        Math.sin(rad(d-b)/2)**2;

    return 6371000*2*Math.asin(
        Math.sqrt(Math.min(1,h))
    );
}

/* HIGH ACCURACY GPS FOR BOTH PORTALS */

function preciseGPS(requiredAccuracy=25) {

    return new Promise((resolve,reject)=>{

        if (!navigator.geolocation)
            return reject(Error('GPS unavailable'));

        let best = null;
        let watch = null;
        let timer = null;
        let finished = false;

        function finish(error) {

            if (finished) return;

            finished = true;

            if (watch !== null)
                navigator.geolocation.clearWatch(watch);

            clearTimeout(timer);

            if (best &&
                best.accuracy <= requiredAccuracy) {

                resolve(best);

            } else {

                reject(Error(error ||
                    'Location accuracy is too low. Enable precise location and retry.'
                ));
            }
        }

        watch = navigator.geolocation.watchPosition(

            p=>{

                let c = p.coords;

                if (Date.now()-p.timestamp > 10000)
                    return;

                if (!Number.isFinite(c.accuracy) ||
                    c.accuracy <= 0)
                    return;

                if (!best ||
                    c.accuracy < best.accuracy) {

                    best = {
                        latitude:c.latitude,
                        longitude:c.longitude,
                        accuracy:c.accuracy
                    };
                }

                if (best.accuracy <= requiredAccuracy)
                    finish();
            },

            e=>{

                if (e.code===1)
                    finish('Allow precise location permission and retry.');
            },

            {
                enableHighAccuracy:true,
                maximumAge:0,
                timeout:25000
            }
        );

        timer = setTimeout(()=>finish(),25000);
    });
}

/* LOAD CUSTOMER MAP */

function loadPreciseMap() {

    if (window.L) return Promise.resolve();

    return new Promise((resolve,reject)=>{

        let css = document.createElement('link');

        css.rel = 'stylesheet';

        css.href =
            'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css';

        document.head.appendChild(css);

        let js = document.createElement('script');

        js.src =
            'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js';

        js.onload = resolve;

        js.onerror = ()=>reject(
            Error('Map could not load. Please retry.')
        );

        document.head.appendChild(js);
    });
}

/* CUSTOMER CURRENT LOCATION */

async function captureDeliveryLocation() {

    let field = $('deliveryGps');

    field.value = '';

    $('placeOrder').disabled = true;

    $('gpsMessage').textContent =
        'Opening location verification…';

    try {

        await loadPreciseMap();

        if ($('deliveryGps') !== field)
            return;

        if (preciseMap) {

            preciseMap.remove();
            preciseMap = null;
        }

        $('preciseLocationPanel')?.remove();

        let panel = document.createElement('div');

        panel.id = 'preciseLocationPanel';

        panel.innerHTML = `
            <h3>📍 Delivery location</h3>

            <p class="muted">
                Check your exact location before confirming.
            </p>

            <div id="preciseMapCanvas"></div>

            <div class="detected-address">

                <small>SELECTED LOCATION</small>

                <strong id="detectedAddress">
                    Select your location on the map
                </strong>

                <p id="locationAccuracy"></p>

            </div>

            <button type="button"
                class="secondary"
                onclick="detectPreciseCustomer()">

                📍 Detect current location again

            </button>

            <button type="button"
                onclick="confirmPreciseLocation()">

                Confirm delivery location

            </button>
        `;

        $('gpsMessage').after(panel);

        preciseMap = L.map('preciseMapCanvas')
            .setView([14.4644,75.9218],14);

        L.tileLayer(
            'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
            {
                maxZoom:19,
                attribution:'&copy; OpenStreetMap contributors'
            }
        ).addTo(preciseMap);

        precisePin = null;

        preciseMap.on('click',e=>{

            locationRequest++;

            setPrecisePin(
                e.latlng.lat,
                e.latlng.lng
            );
        });

        setTimeout(()=>{
            preciseMap?.invalidateSize();
        },300);

        $('gpsMessage').textContent =
            'Verify your exact delivery point.';

        detectPreciseCustomer();

    } catch(e) {

        $('gpsMessage').textContent = e.message;
    }
}

/* AUTOMATIC ADDRESS DETECTION */

async function reverseDeliveryAddress(lat,lon) {

    let request = ++addressRequest;

    let element = $('detectedAddress');

    detectedAddress = '';

    element.textContent =
        'Finding your address…';

    try {

        let url =
            'https://nominatim.openstreetmap.org/reverse' +
            '?format=jsonv2' +
            '&lat='+encodeURIComponent(lat) +
            '&lon='+encodeURIComponent(lon) +
            '&zoom=18&addressdetails=1' +
            '&accept-language=en';

        let response = await fetch(url);

        if (!response.ok)
            throw Error('Address unavailable');

        let data = await response.json();

        if (request !== addressRequest ||
            $('detectedAddress') !== element)
            return;

        if (!data.display_name)
            throw Error('Address unavailable');

        detectedAddress = data.display_name;

        element.textContent = 'Suggested address (verify locality): '+detectedAddress;

    } catch(e) {

        if (request === addressRequest &&
            $('detectedAddress') === element) {

            element.textContent =
                'Automatic address unavailable. Verify the map and enter your full address manually.';
        }
    }
}

/* MOVABLE DELIVERY PIN */

function setPrecisePin(lat,lon) {

    $('deliveryGps').value = '';

    $('placeOrder').disabled = true;

    detectedAddress = '';

    if (!precisePin) {

        precisePin = L.marker(
            [lat,lon],
            {
                draggable:true
            }
        ).addTo(preciseMap);

        precisePin.on('dragstart',()=>{

            locationRequest++;
            addressRequest++;

            detectedAddress = '';

            $('deliveryGps').value = '';

            $('placeOrder').disabled = true;
        });

        precisePin.on('dragend',()=>{

            let p = precisePin.getLatLng();

            setPrecisePin(p.lat,p.lng);
        });

    } else {

        precisePin.setLatLng([lat,lon]);
    }

    $('locationAccuracy').textContent =
        deliveryArea(lat,lon) ?
        'Check the pin at your doorstep. The suggested locality may be inaccurate.' :
        'Outside our delivery area.';

    reverseDeliveryAddress(lat,lon);
}

/* DETECT CUSTOMER GPS */

async function detectPreciseCustomer() {

    let request = ++locationRequest;

    let field = $('deliveryGps');

    field.value = '';

    $('placeOrder').disabled = true;

    $('locationAccuracy').textContent =
        'Searching for accurate GPS…';

    try {

        let p = await preciseGPS(25);

        if (request !== locationRequest ||
            $('deliveryGps') !== field)
            return;

        if (!deliveryArea(
            p.latitude,p.longitude
        )) {

            if (precisePin) {

                preciseMap.removeLayer(precisePin);

                precisePin = null;
            }

            addressRequest++;
            detectedAddress = '';

            $('detectedAddress').textContent =
                'Location outside Davanagere delivery area';

            $('locationAccuracy').textContent =
                'GPS detected a different area. Select your correct location manually.';

            return;
        }

        setPrecisePin(
            p.latitude,
            p.longitude
        );

        preciseMap.setView(
            [p.latitude,p.longitude],18
        );

        $('locationAccuracy').textContent =
            'Estimated GPS accuracy: '+
            Math.round(p.accuracy)+
            ' metres. Verify your doorstep.';

    } catch(e) {

        if (request === locationRequest &&
            $('deliveryGps') === field) {

            $('locationAccuracy').textContent =
                e.message+
                ' You can select your location manually.';
        }
    }
}

/* CONFIRM CUSTOMER LOCATION */

function confirmPreciseLocation() {

    if (!precisePin)
        return toast('Select your delivery location');

    let p = precisePin.getLatLng();

    if (!deliveryArea(p.lat,p.lng))
        return toast('Location outside delivery area');

    locationRequest++;

    $('deliveryGps').value =
        p.lat.toFixed(7)+','+
        p.lng.toFixed(7);

    let address = $('modal').querySelector(
        '[name="address"]'
    );

    if (address &&
        !address.value.trim() &&
        detectedAddress) {

        address.placeholder = 'Suggested: '+detectedAddress; // Require customer to enter their verified address
    }

    $('gpsMessage').textContent =
        '✓ Delivery location confirmed';

    $('locationAccuracy').textContent =
        'Pin confirmed. Enter your correct house number, street, locality and landmark in the address field.';

    $('placeOrder').disabled = false;

    toast('Delivery location saved');
}

/* RIDER HIGH ACCURACY LOCATION */

async function gpsSample() {

    let p = await preciseGPS(25);

    if (!deliveryArea(
        p.latitude,p.longitude
    )) {

        throw Error(
            'Rider location outside delivery area. Check your GPS.'
        );
    }

    return {

        location:
            p.latitude.toFixed(7)+','+
            p.longitude.toFixed(7),

        accuracy:p.accuracy
    };
}

/* END PRECISE LOCATION UPDATE */

/* APPU navigation, alerts and password visibility */
let appuAudio=null, appuWake=null, appuWakePending=false;
let appuRouteMap=null, appuRouteMarker=null, appuRouteLine=null, appuRouteOrder=null;
let appuRouteTimer=null, appuRouteRequest=0, appuRouteLast=0;
let alertNodes=[], alertNext=0, alertUnlockBusy=false;
function pendingAlerts(){return (admin||driver)&&user?orders.filter(o=>o.status===(driver?'Assigned':'New')):[];}
function stopOrderSound(){for(const n of alertNodes){try{n.stop();}catch{}}alertNodes=[];alertNext=0;}
function playOrderSound(){
 if(!appuAudio||appuAudio.state!=='running')return;
 const now=appuAudio.currentTime;
 if(now<alertNext)return;
 alertNext=now+3.8;
 for(let i=0;i<12;i++){
  const o=appuAudio.createOscillator(),g=appuAudio.createGain(),t=now+i*.25;
  o.type='triangle';o.frequency.value=i%2?1320:880;
  g.gain.setValueAtTime(.001,t);g.gain.linearRampToValueAtTime(.65,t+.025);g.gain.setValueAtTime(.65,t+.15);g.gain.exponentialRampToValueAtTime(.001,t+.22);
  o.connect(g);g.connect(appuAudio.destination);alertNodes.push(o);
  o.onended=()=>{alertNodes=alertNodes.filter(n=>n!==o);o.disconnect();g.disconnect();};o.start(t);o.stop(t+.24);
 }
}
function syncOrderAlarm(){
 if(!admin&&!driver)return;
 const pending=pendingAlerts(),navEl=$('nav');
 let banner=$('appuOrderAlert');
 if(!banner&&navEl){banner=document.createElement('div');banner.id='appuOrderAlert';banner.setAttribute('role','status');banner.style.cssText='position:sticky;top:0;z-index:90;padding:12px;text-align:center;background:#b42318;color:white;font-weight:700';document.body.prepend(banner);}
 if(banner){banner.hidden=!pending.length;banner.textContent=pending.length?('🔔 '+pending.length+(driver?' delivery assignment(s) waiting for acceptance':' new order(s) waiting for action')+(appuAudio?.state==='running'?'':' — tap Enable sound')):'';}
 const button=$('appuSoundButton');if(button)button.textContent=appuAudio?.state==='running'?'🔔 Sound enabled':'🔔 Enable sound';
 if(pending.length)playOrderSound();else if(alertNodes.length||alertNext)stopOrderSound();
}
async function enableOrderSound(test=true){
 if(alertUnlockBusy)return;alertUnlockBusy=true;
 try{const AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw Error('Audio not supported');appuAudio=appuAudio||new AC();await appuAudio.resume();if(appuAudio.state!=='running')throw Error('Tap Enable sound again');syncOrderAlarm();if(test&&!pendingAlerts().length){playOrderSound();toast('Sound enabled');}}
 catch(e){if(test)toast(e.message);}finally{alertUnlockBusy=false;}
}
function unlockOnInteraction(){if((admin||driver)&&appuAudio?.state!=='running')enableOrderSound(false);}
if(admin||driver){document.addEventListener('pointerdown',unlockOnInteraction,true);document.addEventListener('keydown',unlockOnInteraction,true);document.addEventListener('click',unlockOnInteraction,true);document.addEventListener('visibilitychange',()=>{if(!document.hidden){syncOrderAlarm();if(user)refresh();}});}
const originalNav=nav;
nav=function(){originalNav();if((admin||driver)&&user){const b=document.createElement('button');b.id='appuSoundButton';b.className='secondary';b.textContent='🔔 Enable sound';b.onclick=()=>enableOrderSound(true);$('nav').appendChild(b);}syncOrderAlarm();};
setInterval(()=>{if((admin||driver)&&pendingAlerts().length)syncOrderAlarm();else if((admin||driver)&&alertNodes.length&&alertNext&&appuAudio&&appuAudio.currentTime>=alertNext)stopOrderSound();},500);
const originalModal=modal;
modal=function(html){originalModal(html);$('modal').querySelectorAll('input[type=password]').forEach(input=>{const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent='Show password';b.onclick=()=>{const show=input.type==='password';input.type=show?'text':'password';b.textContent=show?'Hide password':'Show password';};input.after(b);});};
async function keepRiderAwake(){if(appuWake||appuWakePending||!navigator.wakeLock||document.hidden)return;appuWakePending=true;try{appuWake=await navigator.wakeLock.request('screen');appuWake.addEventListener('release',()=>{appuWake=null;});}catch{}finally{appuWakePending=false;}}
function releaseRiderAwake(){if(appuWake){appuWake.release().catch(()=>{});appuWake=null;}}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&driver&&user&&orders.some(o=>o.tracking&&ridingStatuses.includes(o.status))){keepRiderAwake();trackJourney();}});
function closeRiderNavigation(){appuRouteRequest++;clearInterval(appuRouteTimer);appuRouteTimer=null;if(appuRouteMap){appuRouteMap.remove();appuRouteMap=null;}appuRouteMarker=null;appuRouteLine=null;appuRouteOrder=null;}
$('modal').addEventListener('close',closeRiderNavigation);
async function openRiderNavigation(id){
    const o=orders.find(x=>x.id===id);if(!o||!o.location)return toast('Customer pin unavailable');
    if(!ridingStatuses.includes(o.status))return toast('Press Start delivery before navigating');
    closeRiderNavigation(); const dest=o.location.split(',').map(Number);
    modal(`<h2>Navigate to customer</h2><p>${esc(o.address)}</p><div id="riderRouteMap" style="height:340px;width:100%;border-radius:12px"></div><p id="riderRouteInfo">Finding current GPS and road route…</p><button type="button" class="secondary" onclick="updateRiderRoute(true)">Refresh route</button><p class="muted">Keep this map open. Road route is guidance only; billing uses recorded GPS travel.</p><a target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(o.location)}&travelmode=two-wheeler">Open Google Maps (may interrupt tracking)</a>`);
    const el=$('riderRouteMap');try{await loadPreciseMap();if($('riderRouteMap')!==el||!$('modal').open)return;appuRouteOrder=id;appuRouteMap=L.map(el).setView(dest,16);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap contributors'}).addTo(appuRouteMap);L.marker(dest).addTo(appuRouteMap).bindPopup('Customer confirmed pin');await keepRiderAwake();updateRiderRoute(true);appuRouteTimer=setInterval(()=>updateRiderRoute(false),3000);}catch(e){if($('riderRouteInfo'))$('riderRouteInfo').textContent=e.message;}
}
async function updateRiderRoute(force){
    const o=orders.find(x=>x.id===appuRouteOrder), info=$('riderRouteInfo');if(!o||!info||!appuRouteMap||!$('modal').open)return;
    if(!riderFix||Date.now()-riderFix.timestamp>10000){info.textContent='Waiting for fresh rider GPS…';return;}
    const pos=riderFix.location.split(',').map(Number),dest=o.location.split(',').map(Number);
    if(!appuRouteMarker)appuRouteMarker=L.circleMarker(pos,{radius:9,color:'#1769d1',fillOpacity:1}).addTo(appuRouteMap).bindPopup('Rider current location');else appuRouteMarker.setLatLng(pos);
    if(!force&&Date.now()-appuRouteLast<30000)return;appuRouteLast=Date.now();const req=++appuRouteRequest;
    try{const url='https://router.project-osrm.org/route/v1/driving/'+[pos[1],pos[0]].join(',')+';'+[dest[1],dest[0]].join(',')+'?overview=full&geometries=geojson';const r=await fetch(url);const j=await r.json();if(req!==appuRouteRequest||!appuRouteMap)return;const route=j.routes?.[0];if(!route)throw Error('Route unavailable');if(appuRouteLine)appuRouteMap.removeLayer(appuRouteLine);appuRouteLine=L.geoJSON(route.geometry,{style:{color:'#1769d1',weight:5}}).addTo(appuRouteMap);if(force)appuRouteMap.fitBounds(appuRouteLine.getBounds(),{padding:[25,25]});info.textContent='Suggested road route: '+(route.distance/1000).toFixed(2)+' km · '+Math.ceil(route.duration/60)+' min (car estimate).';}catch(e){if(req===appuRouteRequest)info.textContent='Road route unavailable. Customer pin and live GPS remain visible.';}
}

/* Premium customer cart: no changes to GPS, orders or billing APIs. */
if(!admin&&!driver){
 const css=document.createElement('style');css.textContent=`#appuCartDock{position:fixed;bottom:calc(14px + env(safe-area-inset-bottom,0px));left:50%;transform:translateX(-50%);width:min(92%,540px);z-index:80;background:#08783e;color:white;border:0;border-radius:18px;padding:14px 18px;display:flex;align-items:center;justify-content:space-between;text-align:left;box-shadow:0 8px 32px #003b3750;font:inherit;cursor:pointer}#appuCartDock[hidden]{display:none}#appuCartDock small{display:block;color:#e1f8e8;font-size:12px}#appuCartDock strong{font-size:16px}body.appu-cart-visible{padding-bottom:100px}.appu-basket-row{display:flex;align-items:center;gap:12px;padding:14px 0;border-bottom:1px solid #e1e9e4}.appu-basket-row img{width:58px;height:58px;object-fit:cover;border-radius:12px}.appu-basket-info{flex:1;min-width:0}.appu-basket-qty{display:flex;align-items:center;gap:8px}.appu-basket-qty button{padding:7px 12px}.appu-cart-proceed{width:100%;margin-top:12px}.appu-cart-note{font-size:13px;color:#52665a;line-height:1.5}`;document.head.appendChild(css);
 const dock=document.createElement('button');dock.id='appuCartDock';dock.type='button';dock.hidden=true;dock.onclick=()=>showCart();document.body.appendChild(dock);
 function updateCartDock(){const ps=catalog.products.filter(p=>cart[p.id]>0),n=ps.reduce((s,p)=>s+cart[p.id],0),total=ps.reduce((s,p)=>s+p.price*cart[p.id],0);dock.hidden=!n;document.body.classList.toggle('appu-cart-visible',!!n);dock.innerHTML=`<span><strong>${n} ${n===1?'item':'items'} · ${money(total)}</strong><small>Item total · Pay after delivery</small></span><strong>View cart ›</strong>`;}
 const previousNav=nav;nav=function(){previousNav();updateCartDock();};
 showCart=function(){const ps=catalog.products.filter(p=>cart[p.id]>0),total=ps.reduce((s,p)=>s+p.price*cart[p.id],0);modal(`<h2>Your shopping cart</h2><p class="muted">Review your items before placing your order.</p>${ps.map(p=>`<div class="appu-basket-row">${p.photo&&/^(https?:\/\/|data:image\/)/i.test(p.photo)?`<img src="${esc(p.photo)}" alt="">`:''}<div class="appu-basket-info"><b>${esc(p.name)}</b><div>${money(p.price)} / ${esc(p.unit)}</div><b>${money(p.price*cart[p.id])}</b></div><div class="appu-basket-qty"><button class="secondary" onclick="qty(${p.id},-1)">−</button><b>${cart[p.id]}</b><button class="secondary" ${cart[p.id]>=p.stock?'disabled':''} onclick="qty(${p.id},1)">+</button></div></div>`).join('')||'<p>Your cart is empty. Add your favourite products to get started.</p>'}${ps.length?`<div class="bill"><div class="row">Item total <b>${money(total)}</b></div><div class="row">Service charge <b>₹20.00</b></div><div class="row">Delivery charge <b>Calculated after delivery</b></div></div><p class="appu-cart-note">No payment now. Your final bill and payment options will be available in My orders after delivery.</p><button class="appu-cart-proceed" onclick="checkout()">Proceed to checkout ›</button>`:''}`);};
 updateCartDock();
}
