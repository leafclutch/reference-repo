// menu.js 

// --- CONFIGURATION ---
const SUPABASE_URL = 'URL';
const SUPABASE_ANON_KEY = 'KEY'; 

// Initialize Supabase Client
var supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let menuItems = [];
let uniqueCategories = []; 
let activeCategory = 'All'; 
let cart = []; 
let currentTable = null; 
let currentOpenOrder = null; 
let orderSubscription = null; 

// --- UTILITY FUNCTIONS ---
function standardizeCategoryName(category) {
    if (!category || typeof category !== 'string' || category.length === 0) return '';
    return category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();
}

function toPaise(rupees) {
    return Math.round(parseFloat(rupees || 0) * 100);
}

function formatPaiseToRupees(paise) {
    return (Math.round(paise) / 100).toFixed(2);
}

// --- 1. INITIALIZATION AND SETUP ---
function getUrlParameter(name) {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get(name);
}

document.addEventListener('DOMContentLoaded', async () => {
    const tableId = getUrlParameter('table');
    
    // ✅ RELAXED VALIDATION: Allows names like "susant", "table-1", or "R1"
    if (!tableId || tableId.trim().length === 0) {
        document.getElementById('table-info').textContent = 'Error';
        document.getElementById('order-status').textContent = 'No table/customer ID found in URL.';
        return;
    }

    currentTable = tableId.trim(); 
    const tableInfoEl = document.getElementById('table-info'); 
    if(tableInfoEl) {
        // Display the name directly if it's long, otherwise prefix with Table:
        tableInfoEl.textContent = currentTable.length > 3 ? currentTable : `Table: ${currentTable}`;
    }

    await fetchMenu();
    renderCategoryFilter(); 
    await checkForOpenTab();

    const placeOrderBtn = document.getElementById('place-order-btn');
    if (placeOrderBtn) placeOrderBtn.addEventListener('click', sendOrder);
    
    updateCartDisplay();
});

// --- 2. DATA FETCHING & OPEN TAB CHECK ---
async function fetchMenu() {
    const { data, error } = await supabase
        .from('menus')
        .select('*')
        .eq('is_available', true) 
        .order('category, item_name', { ascending: true });

    if (error) {
        document.getElementById('menu-items').innerHTML = `<h2 class="text-red-500">❌ Failed to load menu.</h2>`;
        return;
    }

    menuItems = data;
    const categories = new Set(data.map(item => standardizeCategoryName(item.category)));
    uniqueCategories = ['All', ...Array.from(categories)].sort();
    renderMenu(); 
}

async function checkForOpenTab() {
    const orderStatusEl = document.getElementById('order-status');
    orderStatusEl.textContent = 'Checking for existing orders...';

    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('table_number', currentTable) 
        // ✅ CRITICAL FIX: Ignore 'credit' orders so the screen clears for new customers
        .not('status', 'in', '("paid", "cancelled", "credit")') 
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
        
    if (error && error.code !== 'PGRST116') { 
        orderStatusEl.textContent = 'Error checking status.';
        return;
    }
    
    if (data) {
        currentOpenOrder = data;
        renderOpenTabDisplay(data);
        orderStatusEl.textContent = `Open Tab: #${data.id.substring(0, 8)} (Status: ${data.status.toUpperCase()})`;
        subscribeToOrderChanges(data.id);
        return;
    }

    currentOpenOrder = null;
    orderStatusEl.textContent = 'Ready to take new order.';
    renderOpenTabDisplay(null);
    
    if (orderSubscription) {
        supabase.removeChannel(orderSubscription);
        orderSubscription = null;
    }
}

function subscribeToOrderChanges(orderId) {
    if (orderSubscription) supabase.removeChannel(orderSubscription);
    
    orderSubscription = supabase
        .channel(`order_updates_${orderId}`) 
        .on('postgres_changes', 
            { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` }, 
            payload => {
                currentOpenOrder = payload.new;
                renderOpenTabDisplay(payload.new);
                document.getElementById('order-status').textContent = 
                    `Open Tab: #${payload.new.id.substring(0, 8)} (Status: ${payload.new.status.toUpperCase()})`;
            })
        .on('postgres_changes', 
            { event: 'DELETE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` }, 
            () => renderOpenTabDisplay({ status: 'cancelled', order_items: [], total_amount: 0 }))
        .subscribe();
}

async function clearCustomerMessage(orderId) {
    const { error } = await supabase.from('orders').update({ customer_message: null }).eq('id', orderId);
    if (error) alert('Could not dismiss message.');
    else await checkForOpenTab(); 
}

function renderOpenTabDisplay(order) {
    const existingItemsContainer = document.getElementById('existing-tab-items');
    existingItemsContainer.innerHTML = ''; 
    
    // ✅ SESSION ENDS: If status is paid, cancelled, or credit
    if (order && (order.status === 'paid' || order.status === 'cancelled' || order.status === 'credit')) {
        currentOpenOrder = null; 
        existingItemsContainer.innerHTML = `
            <p class="text-lg text-green-600 font-semibold mb-3">✅ Your session has ended.</p>
            <p class="text-sm text-gray-500">Ready for your next order.</p>
        `;
        if (orderSubscription) {
             supabase.removeChannel(orderSubscription);
             orderSubscription = null;
        }
        cart = []; 
        updateCartDisplay(); 
        return; 
    }
    
    if (order && order.order_items && order.order_items.length > 0) {
        if (order.customer_message) {
             const messageEl = document.createElement('div');
             messageEl.className = 'bg-yellow-100 border-l-4 border-yellow-500 text-yellow-700 p-3 mb-3';
             messageEl.innerHTML = `
                <p class="font-bold">⚠️ MESSAGE FROM KITCHEN:</p>
                <p class="text-sm">${order.customer_message}</p>
                <button onclick="clearCustomerMessage('${order.id}')" class="mt-2 text-xs py-1 px-2 bg-yellow-500 text-white rounded-md">Dismiss</button>
             `;
             existingItemsContainer.appendChild(messageEl);
        }

        const servedCount = order.served_item_count || 0;
        const summaryEl = document.createElement('div');
        summaryEl.className = 'flex justify-between items-center text-lg font-bold border-b pb-2';
        summaryEl.innerHTML = `<span>Total:</span><span class="text-red-500">Rs. ${parseFloat(order.total_amount).toFixed(2)}</span>`;
        existingItemsContainer.appendChild(summaryEl);

        order.order_items.forEach((item, idx) => {
            const itemEl = document.createElement('div');
            itemEl.className = `flex justify-between text-sm py-1 ${idx < servedCount ? 'text-gray-400 line-through' : 'font-bold'}`;
            itemEl.innerHTML = `<span>${item.item} ${idx < servedCount ? '' : '(Waiting)'}</span><span>${item.qty} x Rs. ${item.price}</span>`;
            existingItemsContainer.appendChild(itemEl);
        });
    } else {
        existingItemsContainer.innerHTML = '<p class="text-sm text-gray-500">No active tab.</p>';
    }
    updateCartDisplay();
}

// --- 3. MENU RENDERING ---
function renderCategoryFilter() {
    const filterContainer = document.getElementById('category-filter');
    if (!filterContainer) return;
    filterContainer.innerHTML = '';
    const selectEl = document.createElement('select');
    selectEl.className = 'w-full py-2 px-3 bg-white border rounded-lg';
    selectEl.onchange = (e) => { activeCategory = e.target.value; renderMenu(); };
    uniqueCategories.forEach(cat => {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat === 'All' ? 'All Categories' : cat;
        if (cat === activeCategory) opt.selected = true;
        selectEl.appendChild(opt);
    });
    filterContainer.appendChild(selectEl);
}

function renderMenu() {
    const menuItemsEl = document.getElementById('menu-items');
    if (!menuItemsEl) return;
    menuItemsEl.innerHTML = '';
    const items = activeCategory === 'All' ? menuItems : menuItems.filter(i => standardizeCategoryName(i.category) === activeCategory);
    items.forEach(item => {
        const div = document.createElement('div');
        div.className = 'bg-white p-4 rounded-xl flex justify-between items-center shadow-sm';
        div.innerHTML = `
            <div><h4 class="font-semibold">${item.item_name}</h4><p class="text-sm">Rs. ${item.price.toFixed(2)}</p></div>
            <button onclick="addToCart('${item.id}', '${item.item_name.replace(/'/g, "\\'")}', ${item.price})" class="bg-indigo-500 text-white py-1 px-4 rounded-full">Add</button>
        `;
        menuItemsEl.appendChild(div);
    });
}

// --- 4. CART MANAGEMENT ---
function addToCart(id, item, price) {
    const existing = cart.find(i => i.id === id);
    if (existing) existing.qty++;
    else cart.push({ id, item, price_paise: toPaise(price), qty: 1 });
    updateCartDisplay();
}

function updateCartQuantity(index, delta) {
    cart[index].qty += delta;
    if (cart[index].qty <= 0) cart.splice(index, 1);
    updateCartDisplay();
}

function updateCartQuantity(index, delta) {
    if (cart[index]) {
        cart[index].qty += delta;
        if (cart[index].qty <= 0) {
            cart.splice(index, 1);
        }
    }
    updateCartDisplay();
}

function updateCartDisplay() {
    const list = document.getElementById('new-cart-list');
    const total = document.getElementById('cart-total');
    const btn = document.getElementById('place-order-btn');
    if (!list) return;

    let sum = 0;
    list.innerHTML = cart.length === 0 ? '<p class="text-gray-400">Cart empty.</p>' : '';
    cart.forEach((item, idx) => {
        sum += item.price_paise * item.qty;
        const li = document.createElement('li');
        li.className = 'flex justify-between py-1 border-b';
        li.innerHTML = `<span>${item.item} (${item.qty})</span><div class="flex items-center space-x-2"><span>Rs. ${formatPaiseToRupees(item.price_paise * item.qty)}</span><button onclick="updateCartQuantity(${idx}, 1)" class="w-6 h-6 bg-gray-100 rounded">+</button><button onclick="updateCartQuantity(${idx}, -1)" class="w-6 h-6 bg-gray-100 rounded">-</button></div>`;
        list.appendChild(li);
    });
    total.textContent = `Rs. ${formatPaiseToRupees(sum)}`;
    if(btn) {
        btn.disabled = cart.length === 0;
        btn.textContent = currentOpenOrder ? 'Add to Open Tab' : 'Place New Order';
    }
}

// --- 5. ORDER SUBMISSION ---
async function sendOrder() {
    if (cart.length === 0 || !currentTable) return;
    const itemsPayload = cart.map(i => ({ item: i.item, qty: i.qty, price: parseFloat(formatPaiseToRupees(i.price_paise)), item_id: i.id }));
    const btn = document.getElementById('place-order-btn');
    btn.disabled = true;

    let result;
    if (currentOpenOrder) {
        const newTotalRupees = formatPaiseToRupees(toPaise(currentOpenOrder.total_amount) + cart.reduce((acc, i) => acc + (i.price_paise * i.qty), 0));
        result = await supabase.from('orders').update({
            order_items: [...currentOpenOrder.order_items, ...itemsPayload],
            total_amount: newTotalRupees,
            status: 'preparing'
        }).eq('id', currentOpenOrder.id);
    } else {
        const total = formatPaiseToRupees(cart.reduce((acc, i) => acc + (i.price_paise * i.qty), 0));
        result = await supabase.from('orders').insert([{ table_number: currentTable, order_items: itemsPayload, total_amount: total, status: 'pending', served_item_count: 0 }]);
    }

    if (result.error) alert('Error: ' + result.error.message);
    else { alert('Order sent!'); cart = []; await checkForOpenTab(); updateCartDisplay(); }
    btn.disabled = false;
}