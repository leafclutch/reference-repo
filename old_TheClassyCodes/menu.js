// menu.js 

// --- CONFIGURATION ---
const SUPABASE_URL = 'https://lpezoifxujszpljuyuye.supabase.co';
// WARNING: REPLACE THIS WITH YOUR REAL Supabase ANON KEY
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxwZXpvaWZ4dWpzenBsanV5dXllIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjQ4NTg1MDIsImV4cCI6MjA4MDQzNDUwMn0.QB5ocKGchanyoH0fcnCpNQCiRHuODNNFlKPL6TFBJew'; 
// ---------------------

// Initialize Supabase Client
var supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let menuItems = [];
let uniqueCategories = []; 
let activeCategory = 'All'; 
let cart = []; // Array of { id, item, price_paise, qty } 
let currentTable = null; 
let currentOpenOrder = null; 
let orderSubscription = null; 

// --- UTILITY FUNCTIONS ---
function standardizeCategoryName(category) {
    if (!category || typeof category !== 'string' || category.length === 0) {
        return '';
    }
    return category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();
}

function toPaise(rupees) {
    return Math.round(parseFloat(rupees || 0) * 100);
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
    
    if (!tableId || !/^[A-Z0-9]+$/i.test(tableId)) { // Allow alphanumeric
        document.getElementById('table-info').textContent = 'Error';
        document.getElementById('order-status').textContent = 'Invalid table ID in URL (must be alphanumeric, e.g., A1 or R3).';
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


// --- 2. DATA FETCHING & OPEN TAB CHECK (Customer Visibility) ---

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

    const { data, error } = await supabase
        .from('orders')
        .select('*')
        .eq('table_number', currentTable) 
        .not('status', 'in', '("paid", "cancelled")') 
        .order('created_at', { ascending: true })
        .limit(1)
        .single();
        
    if (error && error.code !== 'PGRST116') { 
        console.error('Error checking open tab:', error);
        orderStatusEl.textContent = 'Error checking order status.';
        return;
    }
    
    if (data) {
        currentOpenOrder = data;
        renderOpenTabDisplay(data);
        orderStatusEl.textContent = `Open Tab: Order ID ${data.id.substring(0, 8)}... (Status: ${data.status.toUpperCase()})`;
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
    if (orderSubscription) {
        supabase.removeChannel(orderSubscription);
    }
    
    orderSubscription = supabase
        .channel(`order_updates_${orderId}`) 
        .on('postgres_changes', 
            { event: 'UPDATE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` }, 
            payload => {
                const newOrder = payload.new;
                currentOpenOrder = newOrder;
                renderOpenTabDisplay(newOrder);
                document.getElementById('order-status').textContent = 
                    `Open Tab: Order ID ${newOrder.id.substring(0, 8)}... (Status: ${newOrder.status.toUpperCase()})`;
            })
        .on('postgres_changes', 
            { event: 'DELETE', schema: 'public', table: 'orders', filter: `id=eq.${orderId}` }, 
            payload => {
                console.log("Order deleted, triggering session reset.");
                // Passing a terminal state object to reset the display
                renderOpenTabDisplay({ status: 'cancelled', order_items: [], total_amount: 0 }); 
            })
        .subscribe();
}

/**
 * Clears the customer_message field in the database when the customer acknowledges it.
 */
async function clearCustomerMessage(orderId) {
    const { error } = await supabase
        .from('orders')
        .update({ customer_message: null })
        .eq('id', orderId);

    if (error) {
        console.error('Error clearing customer message:', error);
        alert('Could not dismiss message. Please refresh.');
    } else {
        // Force a re-render of the open tab to hide the message immediately
        await checkForOpenTab(); 
    }
}


/**
 * Renders the existing items (the "Open Tab") for the customer, distinguishing served from pending.
 */
function renderOpenTabDisplay(order) {
    const existingItemsContainer = document.getElementById('existing-tab-items');
    existingItemsContainer.innerHTML = ''; 
    
    // Handle terminal statuses (Paid/Cancelled/Deleted)
    if (order && (order.status === 'paid' || order.status === 'cancelled')) {
        
        currentOpenOrder = null; 
        
        existingItemsContainer.innerHTML = `
            <p class="text-lg text-green-600 font-semibold mb-3">✅ Your tab is closed.</p>
            <p class="text-sm text-gray-500">Add items below to place your next order.</p>
        `;
        
        if (orderSubscription) {
             supabase.removeChannel(orderSubscription);
             orderSubscription = null;
        }

        // CRITICAL: If the order is closed, clear the customer's NEW cart.
        cart = []; 
        updateCartDisplay(); 
        return; 
    }
    
    // RENDER OPEN TAB
    if (order && order.order_items && order.order_items.length > 0) {
        
        // Check for an unacknowledged message (Modification Alert)
        if (order.customer_message) {
             const messageEl = document.createElement('div');
             messageEl.className = 'bg-yellow-100 border-l-4 border-yellow-500 text-yellow-700 p-3 mb-3 font-bold';
             messageEl.innerHTML = `
                <p class="font-bold">⚠️ IMPORTANT MESSAGE FROM THE KITCHEN:</p>
                <p class="text-sm mt-1">${order.customer_message}</p>
                <button onclick="clearCustomerMessage('${order.id}')" 
                        class="mt-2 text-xs py-1 px-2 bg-yellow-500 text-white rounded-md hover:bg-yellow-600">
                    Acknowledge & Dismiss
                </button>
             `;
             existingItemsContainer.appendChild(messageEl);
        }

        const servedCount = order.served_item_count || 0;
        const existingItems = order.order_items;

        const totalOrderTotalPaise = toPaise(order.total_amount);

        const summaryEl = document.createElement('div');
        summaryEl.className = 'flex justify-between items-center text-lg font-bold pt-1 pb-2 border-b';
        summaryEl.innerHTML = `
            <span>Current Bill Total:</span>
            <span class="text-red-500">Rs. ${formatPaiseToRupees(totalOrderTotalPaise)}</span>
        `;
        existingItemsContainer.appendChild(summaryEl);


        const listHeader = document.createElement('h4');
        listHeader.className = 'text-base font-semibold text-gray-600 mt-2 mb-1';
        listHeader.textContent = 'Item Status:';
        existingItemsContainer.appendChild(listHeader);

        // 1. Render Served Items (Strikethrough)
        existingItems.slice(0, servedCount).forEach(item => {
            const itemPriceFixed = parseFloat(item.price).toFixed(2); 
            const itemEl = document.createElement('div');
            itemEl.className = 'flex justify-between items-center text-sm py-1 served-item';
            itemEl.innerHTML = `
                <span>${item.item}</span>
                <span class="font-medium">${item.qty} x Rs. ${itemPriceFixed}</span>
            `;
            existingItemsContainer.appendChild(itemEl);
        });

        // 2. Render Unsent/Pending Items (Bold/Highlighted)
        existingItems.slice(servedCount).forEach(item => {
            const itemPriceFixed = parseFloat(item.price).toFixed(2); 
            const itemEl = document.createElement('div');
            itemEl.className = 'flex justify-between items-center text-sm py-1 pending-item';
            itemEl.innerHTML = `
                <span>${item.item} (Waiting)</span>
                <span class="font-medium">${item.qty} x Rs. ${itemPriceFixed}</span>
            `;
            existingItemsContainer.appendChild(itemEl);
        });
        
    } else {
        // If no open order or no items
        existingItemsContainer.innerHTML = '<p class="text-sm text-gray-500">No active tab found. Start a new order!</p>';
    }
    
    updateCartDisplay();
}

// --- 3. MENU RENDERING (Standard) ---
function renderCategoryFilter() {
    const filterContainer = document.getElementById('category-filter');
    if (!filterContainer) return;
    
    filterContainer.innerHTML = '';
    
    const selectEl = document.createElement('select');
    selectEl.id = 'category-select';
    selectEl.className = 'w-full py-2 px-3 text-base bg-white border border-gray-300 rounded-lg focus:outline-none focus:border-indigo-500 transition duration-150';
    
    selectEl.onchange = (event) => {
        activeCategory = event.target.value;
        renderMenu(); 
    };

    uniqueCategories.forEach(category => {
        const option = document.createElement('option');
        option.value = category;
        option.textContent = category === 'All' ? 'All Categories' : category;
        if (category === activeCategory) {
            option.selected = true;
        }
        selectEl.appendChild(option);
    });
    
    filterContainer.appendChild(selectEl);
}

function renderMenu() {
    const menuItemsEl = document.getElementById('menu-items');
    if (!menuItemsEl) return;
    menuItemsEl.innerHTML = '';
    
    let itemsToRender = menuItems;
    
    if (activeCategory !== 'All') {
        itemsToRender = menuItems.filter(item => 
            standardizeCategoryName(item.category) === activeCategory
        );
    }
    
    itemsToRender.forEach(item => {
        renderMenuItemCard(item, menuItemsEl);
    });

    if (itemsToRender.length === 0) {
        menuItemsEl.innerHTML = `<p class="text-center text-gray-500 py-10">No items available in the ${activeCategory} category.</p>`;
    }
}

function renderMenuItemCard(item, container) {
    const itemDiv = document.createElement('div');
    itemDiv.className = 'bg-white p-4 rounded-xl flex justify-between items-center shadow-sm hover:shadow-md transition duration-150';
    
    const safeItemName = item.item_name.replace(/'/g, "\\'"); 
    
    itemDiv.innerHTML = `
        <div>
            <h4 class="font-semibold text-gray-800">${item.item_name}</h4>
            <p class="text-sm text-gray-500">Rs. ${item.price.toFixed(2)}</p>
            ${item.is_special ? '<span class="text-xs text-red-500 font-bold">✨ Special</span>' : ''}
        </div>
        <button onclick="addToCart('${item.id}', '${safeItemName}', ${item.price})"
            class="bg-indigo-500 text-white text-sm font-semibold py-1 px-3 rounded-full hover:bg-indigo-600 transition duration-150">
            Add
        </button>
    `;
    container.appendChild(itemDiv);
}


// --- 4. CART MANAGEMENT (Standard) ---

function addToCart(itemId, itemName, priceRupees) {
    const pricePaise = toPaise(priceRupees); 
    const existingItem = cart.find(item => item.id === itemId);
    
    if (existingItem) {
        existingItem.qty += 1;
    } else {
        cart.push({ id: itemId, item: itemName, price_paise: pricePaise, qty: 1 }); 
    }
    
    const placeOrderBtn = document.getElementById('place-order-btn');
    if (placeOrderBtn) {
        placeOrderBtn.disabled = false;
    }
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
    const newCartList = document.getElementById('new-cart-list');
    const cartTotalElement = document.getElementById('cart-total');
    const placeOrderBtn = document.getElementById('place-order-btn');

    if (!newCartList) return; 

    let totalPaise = 0; 
    newCartList.innerHTML = ''; 
    
    if (cart.length === 0) {
        newCartList.innerHTML = '<p class="text-sm text-gray-400">Cart is empty.</p>';
        cartTotalElement.textContent = 'Rs. 0.00';
        if (placeOrderBtn) placeOrderBtn.disabled = true;
        
    } else {
        cart.forEach((item, index) => {
            const itemTotalPaise = item.price_paise * item.qty;
            totalPaise += itemTotalPaise;
            
            const listItem = document.createElement('li');
            listItem.className = 'flex justify-between items-center text-sm py-1 border-b border-gray-100 group';

            listItem.innerHTML = `
                <div class="flex-grow">
                    <span class="text-gray-800">${item.item}</span> 
                    <span class="text-gray-500 text-xs ml-2">(${item.qty} x Rs. ${formatPaiseToRupees(item.price_paise)})</span>
                </div>
                <div class="flex items-center space-x-2">
                    <span class="font-bold text-indigo-600">Rs. ${formatPaiseToRupees(itemTotalPaise)}</span>
                    <button onclick="updateCartQuantity(${index}, 1)" class="text-xs w-5 h-5 bg-indigo-100 text-indigo-600 rounded-full hover:bg-indigo-200">+</button>
                    <button onclick="updateCartQuantity(${index}, -1)" class="text-xs w-5 h-5 bg-red-100 text-red-600 rounded-full hover:bg-red-200">-</button>
                </div>
            `;
            newCartList.appendChild(listItem);
        });
        
        cartTotalElement.textContent = `Rs. ${formatPaiseToRupees(totalPaise)}`;
        if (placeOrderBtn) placeOrderBtn.disabled = false;
    }
    
    if(placeOrderBtn) {
        placeOrderBtn.textContent = currentOpenOrder ? 'Add to Open Tab' : 'Place New Order';
    }
}


// --- 5. ORDER SUBMISSION (Status Reset Fix) ---

async function sendOrder() {
    if (cart.length === 0 || !currentTable) {
        alert('Your cart is empty or the table number is missing.');
        return;
    }
    
    let newItemsPaiseTotal = 0;
    const itemsPayload = cart.map(item => {
        newItemsPaiseTotal += item.price_paise * item.qty;
        
        return { 
            item: item.item, 
            qty: item.qty,
            price: parseFloat(formatPaiseToRupees(item.price_paise)), 
            item_id: item.id
        };
    });
    
    const placeOrderBtn = document.getElementById('place-order-btn');
    placeOrderBtn.disabled = true;
    placeOrderBtn.textContent = currentOpenOrder ? 'Adding to Tab...' : 'Placing Order...';

    let result;
    
    if (currentOpenOrder) {
        // Adding to an existing open order
        const newOrderItems = [...currentOpenOrder.order_items, ...itemsPayload];
        
        const existingTotalPaise = toPaise(currentOpenOrder.total_amount);
        const finalTotalPaise = existingTotalPaise + newItemsPaiseTotal;
        const finalTotalRupees = formatPaiseToRupees(finalTotalPaise); 
        
        const amountPaidPaise = toPaise(currentOpenOrder.cash_amount) + toPaise(currentOpenOrder.online_amount);
        const newDueAmountPaise = Math.max(0, finalTotalPaise - amountPaidPaise);

        const updates = {
            order_items: newOrderItems,
            total_amount: finalTotalRupees, 
            due_amount: formatPaiseToRupees(newDueAmountPaise),
            // CRITICAL FIX: Reset status to 'preparing' to notify the kitchen
            status: 'preparing', 
        };
        
        result = await supabase
            .from('orders')
            .update(updates)
            .eq('id', currentOpenOrder.id);
            
    } else {
        // Placing a brand new order
        const finalTotalRupees = formatPaiseToRupees(newItemsPaiseTotal); 
        
        result = await supabase
            .from('orders')
            .insert([
                {
                    table_number: currentTable, 
                    order_items: itemsPayload,
                    total_amount: finalTotalRupees,
                    due_amount: finalTotalRupees, 
                    status: 'pending',
                    served_item_count: 0
                }
            ]);
    }

    placeOrderBtn.disabled = false;
    placeOrderBtn.textContent = currentOpenOrder ? 'Add to Open Tab' : 'Place New Order';

    if (result.error) {
        console.error('Error sending order:', result.error);
        alert('❌ Failed to send order: ' + result.error.message);
    } else {
        alert(`✅ Order sent successfully!`);
        cart = []; 
        await checkForOpenTab(); 
        updateCartDisplay();
    }
}