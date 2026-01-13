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
    if (!rupees) return 0;
    // Clean string from any currency symbols or commas before parsing
    const cleanRupees = String(rupees).replace(/[^\d.-]/g, '');
    return Math.round(parseFloat(cleanRupees || 0) * 100);
}

function formatPaiseToRupees(paise) {
    const amount = Math.round(paise); 
    return (amount / 100).toFixed(2);
}

// --- 1. INITIALIZATION AND SETUP ---

function getUrlParameter(name) {
    const urlParams = new URLSearchParams(window.location.search);
    return urlParams.get(name);
}

document.addEventListener('DOMContentLoaded', async () => {
    const tableId = getUrlParameter('table');
    
    if (!tableId || !/^[A-Z0-9]+$/i.test(tableId)) {
        document.getElementById('table-info').textContent = 'Error';
        document.getElementById('order-status').textContent = 'Invalid table ID.';
        return;
    }

    currentTable = tableId.toUpperCase(); 
    const tableInfoEl = document.getElementById('table-info'); 
    if(tableInfoEl) tableInfoEl.textContent = `Table: ${currentTable}`; 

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
        console.error('Error fetching menu:', error);
        document.getElementById('menu-items').innerHTML = `<h2 class="text-xl font-bold text-red-500">❌ Failed to load menu.</h2>`;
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

    // FIX: Using .maybeSingle() instead of .single() to avoid 406 error
    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('table_number', currentTable) 
        .not('status', 'in', '("paid", "cancelled")') 
        .order('created_at', { ascending: false }) // Get the most recent one
        .limit(1)
        .maybeSingle(); 
        
    if (error) { 
        console.error('Error checking open tab:', error);
        orderStatusEl.textContent = 'Error checking order status.';
        return;
    }
    
    if (data) {
        currentOpenOrder = data;
        renderOpenTabDisplay(data);
        orderStatusEl.textContent = `Open Tab: Order #${data.id.substring(0, 5)} (Status: ${data.status.toUpperCase()})`;
        subscribeToOrderChanges(data.id);
    } else {
        currentOpenOrder = null;
        orderStatusEl.textContent = 'Ready to take new order.';
        renderOpenTabDisplay(null);
        if (orderSubscription) {
            supabase.removeChannel(orderSubscription);
            orderSubscription = null;
        }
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
            })
        .subscribe();
}

async function clearCustomerMessage(orderId) {
    await supabase.from('orders').update({ customer_message: null }).eq('id', orderId);
    await checkForOpenTab(); 
}

function renderOpenTabDisplay(order) {
    const existingItemsContainer = document.getElementById('existing-tab-items');
    if (!existingItemsContainer) return;
    existingItemsContainer.innerHTML = ''; 
    
    if (order && (order.status === 'paid' || order.status === 'cancelled')) {
        currentOpenOrder = null; 
        existingItemsContainer.innerHTML = `<p class="text-lg text-green-600 font-semibold mb-3">✅ Your tab is closed.</p>`;
        cart = []; updateCartDisplay(); 
        return; 
    }
    
    if (order && order.order_items) {
        if (order.customer_message) {
             const messageEl = document.createElement('div');
             messageEl.className = 'bg-yellow-100 border-l-4 border-yellow-500 text-yellow-700 p-3 mb-3 font-bold';
             messageEl.innerHTML = `<p>⚠️ KITCHEN MESSAGE: ${order.customer_message}</p>
                <button onclick="clearCustomerMessage('${order.id}')" class="mt-2 text-xs py-1 px-2 bg-yellow-500 text-white rounded">Dismiss</button>`;
             existingItemsContainer.appendChild(messageEl);
        }

        const totalOrderTotalPaise = toPaise(order.total_amount);
        const summaryEl = document.createElement('div');
        summaryEl.className = 'flex justify-between items-center text-lg font-bold pt-1 pb-2 border-b';
        summaryEl.innerHTML = `<span>Current Bill:</span><span class="text-red-500">Rs. ${formatPaiseToRupees(totalOrderTotalPaise)}</span>`;
        existingItemsContainer.appendChild(summaryEl);

        order.order_items.forEach((item, idx) => {
            const isServed = idx < (order.served_item_count || 0);
            const itemEl = document.createElement('div');
            itemEl.className = `flex justify-between text-sm py-1 ${isServed ? 'opacity-50 line-through' : 'font-bold text-indigo-700'}`;
            itemEl.innerHTML = `<span>${item.item} ${isServed ? '(Served)' : '(Pending)'}</span><span>${item.qty} x Rs. ${item.price}</span>`;
            existingItemsContainer.appendChild(itemEl);
        });
    } else {
        existingItemsContainer.innerHTML = '<p class="text-sm text-gray-500">No active tab found.</p>';
    }
    
    const placeOrderBtn = document.getElementById('place-order-btn');
    if(placeOrderBtn) placeOrderBtn.textContent = currentOpenOrder ? 'Add to Open Tab' : 'Place New Order';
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
        opt.value = cat; opt.textContent = cat === 'All' ? 'All Categories' : cat;
        selectEl.appendChild(opt);
    });
    filterContainer.appendChild(selectEl);
}

function renderMenu() {
    const menuItemsEl = document.getElementById('menu-items');
    if (!menuItemsEl) return;
    menuItemsEl.innerHTML = '';
    const filtered = activeCategory === 'All' ? menuItems : menuItems.filter(i => standardizeCategoryName(i.category) === activeCategory);
    filtered.forEach(item => {
        const itemDiv = document.createElement('div');
        itemDiv.className = 'bg-white p-4 rounded-xl flex justify-between items-center shadow-sm mb-2';
        itemDiv.innerHTML = `<div><h4 class="font-semibold">${item.item_name}</h4><p class="text-sm text-gray-500">Rs. ${item.price.toFixed(2)}</p></div>
            <button onclick="addToCart('${item.id}', '${item.item_name.replace(/'/g, "\\'")}', ${item.price})" class="bg-indigo-500 text-white py-1 px-4 rounded-full">Add</button>`;
        menuItemsEl.appendChild(itemDiv);
    });
}

// --- 4. CART MANAGEMENT ---
function addToCart(itemId, itemName, price) {
    const existing = cart.find(i => i.id === itemId);
    if (existing) existing.qty++; else cart.push({ id: itemId, item: itemName, price_paise: toPaise(price), qty: 1 });
    updateCartDisplay();
}

function updateCartQuantity(index, delta) {
    if (cart[index]) { cart[index].qty += delta; if (cart[index].qty <= 0) cart.splice(index, 1); }
    updateCartDisplay();
}

function updateCartDisplay() {
    const list = document.getElementById('new-cart-list');
    const total = document.getElementById('cart-total');
    const btn = document.getElementById('place-order-btn');
    if (!list) return;

    let totalP = 0; list.innerHTML = '';
    cart.forEach((item, idx) => {
        totalP += item.price_paise * item.qty;
        const li = document.createElement('li');
        li.className = 'flex justify-between text-sm py-1 border-b';
        li.innerHTML = `<span>${item.item} (${item.qty})</span><div class="space-x-2"><span>Rs. ${formatPaiseToRupees(item.price_paise * item.qty)}</span>
            <button onclick="updateCartQuantity(${idx}, 1)" class="px-1 bg-gray-100">+</button><button onclick="updateCartQuantity(${idx}, -1)" class="px-1 bg-gray-100">-</button></div>`;
        list.appendChild(li);
    });
    total.textContent = `Rs. ${formatPaiseToRupees(totalP)}`;
    if (btn) {
        btn.disabled = cart.length === 0;
        btn.textContent = currentOpenOrder ? 'Add to Open Tab' : 'Place New Order';
    }
}

// --- 5. ORDER SUBMISSION (CRITICAL SYNC FIX) ---

async function sendOrder() {
    if (cart.length === 0 || !currentTable) return;

    const placeOrderBtn = document.getElementById('place-order-btn');
    placeOrderBtn.disabled = true;
    placeOrderBtn.textContent = 'Processing...';

    let itemsPayload = cart.map(i => ({ 
        item: i.item, qty: i.qty, price: parseFloat(formatPaiseToRupees(i.price_paise)), item_id: i.id 
    }));
    
    let newItemsTotalPaise = cart.reduce((sum, i) => sum + (i.price_paise * i.qty), 0);
    let result;

    if (currentOpenOrder) {
        // FIX: Fetch FRESH data from DB before updating to avoid overwriting or 0.00 total
        const { data: freshOrder, error: fetchError } = await supabase
            .from('orders')
            .select('*')
            .eq('id', currentOpenOrder.id)
            .maybeSingle();

        if (fetchError || !freshOrder) {
            alert("Order session expired. Refreshing...");
            location.reload();
            return;
        }

        const combinedItems = [...freshOrder.order_items, ...itemsPayload];
        const updatedTotalPaise = toPaise(freshOrder.total_amount) + newItemsTotalPaise;
        const amountPaidPaise = toPaise(freshOrder.cash_amount) + toPaise(freshOrder.online_amount);
        
        result = await supabase.from('orders').update({
            order_items: combinedItems,
            total_amount: formatPaiseToRupees(updatedTotalPaise),
            due_amount: formatPaiseToRupees(Math.max(0, updatedTotalPaise - amountPaidPaise)),
            status: 'preparing' // Alert admin
        }).eq('id', freshOrder.id);
    } else {
        const totalStr = formatPaiseToRupees(newItemsTotalPaise);
        result = await supabase.from('orders').insert([{
            table_number: currentTable,
            order_items: itemsPayload,
            total_amount: totalStr,
            due_amount: totalStr,
            status: 'pending',
            served_item_count: 0
        }]);
    }

    if (result.error) {
        alert('Error: ' + result.error.message);
        placeOrderBtn.disabled = false;
    } else {
        alert('✅ Order Sent!');
        cart = [];
        await checkForOpenTab();
        updateCartDisplay();
    }
}