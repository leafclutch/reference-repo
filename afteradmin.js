// admin.js

// --- CONFIGURATION ---
const SUPABASE_URL = 'https://qmixdgpebjlotrnlumer.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFtaXhkZ3BlYmpsb3Rybmx1bWVyIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Njc2MzA1MjEsImV4cCI6MjA4MzIwNjUyMX0.5Ytfwwh1mi6TYH5kwpcFQfrZLHSsKWmLieVgCd5b1cI'; 
// ---------------------

var supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
let ordersData = []; // Cache for filtering and summary
let menuCache = []; // Cache menu data for quick modal population

// --- UTILITY FUNCTIONS (For Safe Integer Math) ---

/**
 * Ensures category names are consistently capitalized (Title Case) 
 */
function standardizeCategoryName(category) {
    if (!category || typeof category !== 'string' || category.length === 0) {
        return '';
    }
    return category.charAt(0).toUpperCase() + category.slice(1).toLowerCase();
}

/**
 * Assigns a numeric priority based on the order status for client-side sorting.
 */
function getStatusPriority(status) {
    switch (status) {
        case 'pending':
        case 'preparing': 
            return 1;
        case 'served':
        case 'partially_paid': 
            return 2;
        case 'credit': // Add this: Credit stays high priority like unpaid bills
            return 2.5; 
        case 'cancelled': 
            return 4;
        default: 
            return 3;
    }
}

/**
 * Converts integer Paise back to a formatted Rupee string for display.
 */
function formatPaiseToRupees(paise) {
    const amount = Math.round(paise); 
    return (amount / 100).toFixed(2);
}

/**
 * Converts float/string Rupees to integer Paise.
 */
function toPaise(rupees) {
    return Math.round(parseFloat(rupees || 0) * 100);
}


// --- 1. AUTHENTICATION HANDLER (admin.html) ---

const loginForm = document.getElementById('login-form');
if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('email').value;
        const password = document.getElementById('password').value;
        const messageEl = document.getElementById('login-message');
        messageEl.textContent = 'Logging in...';

        const { data, error } = await supabase.auth.signInWithPassword({ email, password });

        if (error) {
            messageEl.textContent = `Login Failed: ${error.message}`;
        } else if (data.session) {
            const { data: profile, error: profileError } = await supabase
                .from('profiles')
                .select('role')
                .eq('id', data.user.id)
                .single();

            if (profileError || profile.role !== 'admin') {
                await supabase.auth.signOut();
                messageEl.textContent = 'Access Denied: You are not authorized as an admin.';
                return;
            }

            window.location.href = 'dashboard.html';
        }
    });
}

// --- 2. DASHBOARD INITIALIZATION & REALTIME (dashboard.html) ---

async function initDashboard() {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) {
        window.location.href = 'admin.html';
        return;
    }

    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            await supabase.auth.signOut();
            window.location.href = 'admin.html';
        });
    }

    const dateFilter = document.getElementById('date-filter');
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    const todayLocal = `${year}-${month}-${day}`;

    if (dateFilter) {
        dateFilter.value = todayLocal;
        dateFilter.addEventListener('change', fetchOrders);
    }

    await fetchOrders();
    await fetchMenuForAdmin();

    const orderChannel = supabase.channel('public:orders_channel');

    orderChannel
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, payload => {
            triggerNewOrderNotification(payload.new, '🔔 NEW ORDER');
            fetchOrders();
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'orders' }, payload => {
            const newOrder = payload.new;
            // Robust check against local cache to detect item additions accurately
            const oldOrder = ordersData.find(o => o.id === newOrder.id); 
            
            const newStatus = newOrder.status;
            const oldItemsLength = oldOrder ? (oldOrder.order_items ? oldOrder.order_items.length : 0) : 0;
            const newItemsLength = newOrder.order_items ? newOrder.order_items.length : 0;

            // Trigger alert if the order is active (not paid/cancelled) AND new items were added
            if (newStatus !== 'paid' && newStatus !== 'cancelled' && newItemsLength > oldItemsLength) {
                // Ensure we only trigger if the status has not just been served (which also updates length)
                if (newOrder.status !== 'served' || oldOrder.status === 'pending' || oldOrder.status === 'preparing') {
                     triggerNewOrderNotification(newOrder, '➕ ITEMS ADDED');
                }
            }

            fetchOrders();
        })
        .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'orders' }, payload => {
            fetchOrders();
        })
        .subscribe();

    const statusFilter = document.getElementById('status-filter');
    const tableFilter = document.getElementById('table-filter');
    const exportBtn = document.getElementById('export-btn');
    const inputCashAmount = document.getElementById('input-cash-amount');

    if (statusFilter) statusFilter.addEventListener('change', renderOrders);
    // ✅ FIX: Listens for input changes on the table filter (allowing alphanumeric input)
    if (tableFilter) tableFilter.addEventListener('input', renderOrders); 

    if (exportBtn) exportBtn.addEventListener('click', exportOrders);

    if (inputCashAmount) inputCashAmount.addEventListener('input', calculateRemainingOnline);

    const newItemForm = document.getElementById('new-item-form');
    if (newItemForm) {
        newItemForm.addEventListener('submit', handleNewItemCreation);
    }
}

// --- 3. ORDER FETCHING, RENDERING & MANAGEMENT ---

async function fetchOrders() {
    const dateFilter = document.getElementById('date-filter');

    let query = supabase.from('orders').select('*');

    if (dateFilter && dateFilter.value) {
        const selectedDate = dateFilter.value;
        let localStart = new Date(selectedDate);
        localStart.setHours(0, 0, 0, 0);
        const nextDay = new Date(localStart);
        nextDay.setDate(nextDay.getDate() + 1);
        const startISO = localStart.toISOString();
        const endISO = nextDay.toISOString();

        query = query
            .gte('created_at', startISO)
            .lt('created_at', endISO);
    }

    const { data, error } = await query;

    if (error) {
        console.error('Error fetching orders:', error);
        return;
    }

    ordersData = data.sort((a, b) => {
        const priorityA = getStatusPriority(a.status);
        const priorityB = getStatusPriority(b.status);

        if (priorityA !== priorityB) {
            return priorityA - priorityB;
        }

        const dateA = new Date(a.updated_at).getTime();
        const dateB = new Date(b.updated_at).getTime();
        return dateB - dateA;
    });

    renderOrders();
    updateDailySummary();
}

/**
 * Renders the orders list, including visual item separation logic.
 */
function renderOrders() {
    const statusFilter = document.getElementById('status-filter').value;
    const tableFilter = document.getElementById('table-filter').value; // Get the text input value
    const ordersList = document.getElementById('orders-list');
    let pendingCount = 0;

    ordersList.innerHTML = '';

    const filteredOrders = ordersData.filter(order => {
        const matchesStatus = statusFilter === 'all' || order.status === statusFilter;
        // ✅ FIX: This line handles alphanumeric filtering using includes()
        const matchesTable = !tableFilter || order.table_number.toLowerCase().includes(tableFilter.toLowerCase()); 
        return matchesStatus && matchesTable;
    });

    filteredOrders.forEach(order => {
        if (order.status === 'pending' || order.status === 'preparing') {
            pendingCount++;
        }

        let rowStatusClass = '';

        // Updated logic to include the 'credit' status
        if (order.status === 'pending' || order.status === 'preparing') {
            rowStatusClass = 'order-status-pending';
        } else if (order.status === 'served' || order.status === 'partially_paid') {
            rowStatusClass = 'order-status-served';
        } else if (order.status === 'credit') {
            // New class for Ledger items
            rowStatusClass = 'order-status-credit';
        } else if (order.status === 'cancelled') {
            rowStatusClass = 'order-status-cancelled';
        } else {
            rowStatusClass = 'order-status-paid';
        }

        const row = ordersList.insertRow();
        row.className = rowStatusClass;

        row.innerHTML = `
            <td>${order.table_number}</td>
            <td>${new Date(order.created_at).toLocaleTimeString()}</td>
            <td>${formatOrderItems(order.order_items, order.served_item_count, order.status)}</td>
            <td>Rs. ${formatPaiseToRupees(toPaise(order.total_amount))}</td>
            <td>${order.status.toUpperCase().replace('_', ' ')}</td>
            <td>${renderActionButton(order)}</td> 
        `;
    });

    const pendingCountElement = document.getElementById('pending-count');
    if (pendingCountElement) {
        pendingCountElement.textContent = `(${pendingCount} Open Orders)`;
    }
}

/**
 * Formats the order items for display, adding visual separation for newly added items.
 */
function formatOrderItems(items, servedCount, currentStatus) {
    if (!items || items.length === 0) return '';

    servedCount = parseInt(servedCount) || 0;

    const formattedItems = items.map(item => `${item.item} x${item.qty}`);

    let output = '';

    // --- LOGIC FOR ALREADY RECEIVED/PREVIOUSLY SERVED ITEMS ---
    if (servedCount > 0) {
        const servedItems = formattedItems.slice(0, servedCount).join('<br>');
        
        output += `<span style="opacity: 0.6; text-decoration: line-through;">${servedItems}</span>`;
    }

    // --- LOGIC FOR NEWLY ADDED ITEMS (The portion the kitchen hasn't seen yet) ---
    if (items.length > servedCount) {
        // Only show the aggressive "NEW ITEMS ADDED" border if the order is active
        if (currentStatus !== 'paid' && currentStatus !== 'cancelled') {
             // This border visually cues the admin that new action is needed.
             output += `<hr style="border-top: 2px solid #8b0000; margin: 4px 0;"/>
                        <span style="font-weight: bold; color: #8b0000;">*** NEW ITEMS ADDED ***</span>
                        <hr style="border-top: 2px solid #8b0000; margin: 4px 0;"/>`;
        }
        
        const newItems = formattedItems.slice(servedCount).join('<br>');
        output += `<span style="font-weight: bold; color: #8b0000;">${newItems}</span>`;
    } 
    // Case: Initial order (servedCount = 0, items.length > 0)
    else if (servedCount === 0 && items.length > 0) {
        output += formattedItems.join('<br>');
    }

    return output;
}


// function renderActionButton(order) {
//     const orderId = order.id;
//     const currentStatus = order.status;
    
//     const totalAmountPaise = toPaise(order.total_amount);
//     const discountAmountPaise = toPaise(order.discount_amount);
//     // Use Math.round to ensure clean integer math for final calculation
//     const finalAmountPaise = Math.round(totalAmountPaise - discountAmountPaise);
//     const dueAmountPaise = toPaise(order.due_amount);

//     // 1. Action for PENDING or PREPARING (RED/Active)
//     if (currentStatus === 'pending') {
//         return `
//             <button onclick="updateStatusToPreparing('${orderId}')" style="margin-right: 5px; background-color: #e67e22;">Order Received</button>
//             <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e74c3c;">Modify Items / Cancel</button>
//         `;
//     }
//     if (currentStatus === 'preparing') {
//         return `
//             <button onclick="updateStatusToServed('${orderId}')" style="background-color: #27ae60; margin-right: 5px;">Order Ready</button>
//             <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e74c3c;">Modify Items / Cancel</button>
//         `;
//     }

//     // 2. Action for SERVED or PARTIALLY PAID (YELLOW) 
//     if (currentStatus === 'served' || currentStatus === 'partially_paid') {
        
//         // If served, the full net bill is due. If partially_paid, only the due amount is the payment target.
//         const amountToPayNowPaise = currentStatus === 'partially_paid' ? dueAmountPaise : finalAmountPaise;
        
//         const buttonText = currentStatus === 'partially_paid'
//             ? `Finalize Payment (Rs. ${formatPaiseToRupees(dueAmountPaise)} Due)`
//             : `Mark Paid (Rs. ${formatPaiseToRupees(finalAmountPaise)})`;


//         return `
//             <button onclick="showPaymentModal('${orderId}', ${finalAmountPaise}, ${amountToPayNowPaise})" style="background-color: #f1c40f; margin-right: 5px; min-width: 150px;">${buttonText}</button>
            
//             <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e67e22;">Reduce Items</button>
//         `;
//     }

//     // 3. Finalized/Paid/Cancelled orders (GREEN/GRAY)
//     return currentStatus.toUpperCase().replace('_', ' ');
// }


function renderActionButton(order) {
    const orderId = order.id;
    const currentStatus = order.status;
    
    const totalAmountPaise = toPaise(order.total_amount);
    const discountAmountPaise = toPaise(order.discount_amount);
    const finalAmountPaise = Math.round(totalAmountPaise - discountAmountPaise);
    const dueAmountPaise = toPaise(order.due_amount);

    // 1. Action for PENDING or PREPARING (NO CHANGES HERE)
    if (currentStatus === 'pending') {
        return `
            <button onclick="updateStatusToPreparing('${orderId}')" style="margin-right: 5px; background-color: #e67e22;">Order Received</button>
            <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e74c3c;">Modify Items / Cancel</button>
        `;
    }
    if (currentStatus === 'preparing') {
        return `
            <button onclick="updateStatusToServed('${orderId}')" style="background-color: #27ae60; margin-right: 5px;">Order Ready</button>
            <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e74c3c;">Modify Items / Cancel</button>
        `;
    }

    // 2. Action for SERVED or PARTIALLY PAID (ADD CREDIT BUTTON HERE) 
    if (currentStatus === 'served' || currentStatus === 'partially_paid') {
        
        const amountToPayNowPaise = currentStatus === 'partially_paid' ? dueAmountPaise : finalAmountPaise;
        
        const buttonText = currentStatus === 'partially_paid'
            ? `Finalize Payment (Rs. ${formatPaiseToRupees(dueAmountPaise)} Due)`
            : `Mark Paid (Rs. ${formatPaiseToRupees(finalAmountPaise)})`;

        return `
            <button onclick="showPaymentModal('${orderId}', ${finalAmountPaise}, ${amountToPayNowPaise})" style="background-color: #f1c40f; margin-right: 5px; min-width: 150px;">${buttonText}</button>
            
            <button onclick="showCreditFromTable('${orderId}', ${amountToPayNowPaise})" style="background-color: #9b59b6; color: white; margin-right: 5px;">Add to Credit</button>
            
            <button onclick="showModifyOrderModal('${orderId}')" style="background-color: #e67e22;">Reduce Items</button>
        `;
    }

    // 3. Finalized/Paid/Cancelled orders
    return currentStatus.toUpperCase().replace('_', ' ');
}

// --- UPDATE THIS IN YOUR DASHBOARD SCRIPT ---

/**
 * Logic to handle the Credit Modal validation
 */
function setupCreditModalLogic() {
    const phoneInput = document.getElementById('customerPhone');
    const nameInput = document.getElementById('customerName');
    const confirmBtn = document.getElementById('confirmCreditBtn');

    // Lock the name field - it should only be filled by the system
    nameInput.readOnly = true;
    nameInput.placeholder = "Enter phone to find account...";
    confirmBtn.disabled = true;
    confirmBtn.style.opacity = "0.5";

    phoneInput.addEventListener('input', async (e) => {
        const phone = e.target.value.trim();
        
        // Reset when input changes
        if (phone.length < 10) {
            nameInput.value = "";
            confirmBtn.disabled = true;
            confirmBtn.style.opacity = "0.5";
            return;
        }

        nameInput.value = "Searching...";

        try {
            const { data, error } = await supabase
                .from('customers')
                .select('full_name')
                .eq('phone_number', phone)
                .maybeSingle();

            if (data) {
                // ACCOUNT FOUND: Allow Credit
                nameInput.value = data.full_name;
                nameInput.style.color = "#27ae60"; // Green text for success
                confirmBtn.disabled = false;
                confirmBtn.style.opacity = "1";
            } else {
                // NO ACCOUNT: Block Credit
                nameInput.value = "❌ NO ACCOUNT FOUND";
                nameInput.style.color = "#e74c3c"; // Red text for error
                confirmBtn.disabled = true;
                confirmBtn.style.opacity = "0.5";
            }
        } catch (err) {
            console.error("Lookup error:", err);
        }
    });
}

// --- DASHBOARD CREDIT ACCOUNT VALIDATION ---

document.addEventListener('DOMContentLoaded', () => {
    // These IDs must match your dashboard.html inputs
    // Ensure this part uses the same 'sb' or 'supabase' variable defined in your script
const ledgerPhoneInput = document.getElementById('ledger-phone');
const ledgerNameInput = document.getElementById('ledger-name');
const ledgerConfirmBtn = document.getElementById('confirmCreditBtn');

if (ledgerPhoneInput) {
    ledgerPhoneInput.addEventListener('input', async (e) => {
        const phone = e.target.value.trim();

        // 1. Reset UI if phone is too short
        if (phone.length < 10) {
            ledgerNameInput.value = "";
            ledgerConfirmBtn.disabled = true;
            ledgerConfirmBtn.style.opacity = "0.5";
            ledgerConfirmBtn.style.cursor = "not-allowed";
            return;
        }

        ledgerNameInput.value = "🔍 Searching...";

        try {
            // IMPORTANT: Use the same supabase client variable name defined at the top of your admin.js
            // If you defined it as 'const supabase = ...', use 'supabase' here.
            const { data, error } = await supabase 
                .from('customers')
                .select('full_name')
                .eq('phone_number', phone)
                .maybeSingle();

            if (error) throw error;

            if (data) {
                // ACCOUNT FOUND
                ledgerNameInput.value = "✅ " + data.full_name;
                ledgerNameInput.style.color = "#27ae60";
                ledgerConfirmBtn.disabled = false;
                ledgerConfirmBtn.style.opacity = "1";
                ledgerConfirmBtn.style.cursor = "pointer";
            } else {
                // NOT REGISTERED
                ledgerNameInput.value = "❌ NOT REGISTERED";
                ledgerNameInput.style.color = "#e74c3c";
                ledgerConfirmBtn.disabled = true;
                ledgerConfirmBtn.style.opacity = "0.5";
                ledgerConfirmBtn.style.cursor = "not-allowed";
            }
        } catch (err) {
            console.error("Lookup error:", err);
            ledgerNameInput.value = "⚠️ Connection Error";
        }
    });
}
});

// --- Payment Modal Functions (Standard) ---

function showPaymentModal(orderId, netTotalAmountPaise, amountToPayNowPaise) {
    const modal = document.getElementById('payment-modal');

    document.getElementById('modal-title').textContent = `Complete Payment for Order #${orderId.substring(0, 8)}...`;
    document.getElementById('modal-total-amount').textContent = `Rs. ${formatPaiseToRupees(amountToPayNowPaise)}`;
    document.getElementById('modal-order-id').value = orderId;
    document.getElementById('modal-order-total-due').value = amountToPayNowPaise; // *** Integer Paise stored here ***

    document.getElementById('both-payment-inputs').style.display = 'none';
    
    document.getElementById('input-cash-amount').value = '';
    document.getElementById('input-online-amount').value = formatPaiseToRupees(amountToPayNowPaise);

    modal.style.display = 'flex';
}

function calculateRemainingOnline() {
    const totalDuePaise = parseInt(document.getElementById('modal-order-total-due').value); // Integer Paise
    const cashAmountInput = document.getElementById('input-cash-amount');
    const onlineAmountInput = document.getElementById('input-online-amount');

    // Convert input Rupees to integer Paise for calculation
    const cashAmountPaise = toPaise(cashAmountInput.value); 

    if (cashAmountPaise < 0) {
        cashAmountInput.value = '';
        cashAmountInput.style.backgroundColor = '#fce4ec';
        return;
    } else {
        cashAmountInput.style.backgroundColor = 'white';
    }

    // Safe integer math
    const remainingPaise = totalDuePaise - cashAmountPaise;

    // Convert result back to Rupees for display
    onlineAmountInput.value = formatPaiseToRupees(remainingPaise); 
}

function handlePaymentSelection(type) {
    const totalDuePaise = parseInt(document.getElementById('modal-order-total-due').value); // Integer Paise
    const bothInputs = document.getElementById('both-payment-inputs');

    closeModal(); // Close modal first if using simple payment types

    bothInputs.style.display = 'none';

    if (type === 'both') {
        // Re-show the modal for mixed payment calculation
        const modal = document.getElementById('payment-modal');
        modal.style.display = 'flex'; 

        document.getElementById('input-cash-amount').value = '';
        document.getElementById('input-online-amount').value = formatPaiseToRupees(totalDuePaise);
        bothInputs.style.display = 'block';

    } else if (type === 'cash') {
        processPayment(totalDuePaise, 0); 
    } else if (type === 'online') {
        processPayment(0, totalDuePaise); 
    }
}


function processMixedPayment() {
    const totalDuePaise = parseInt(document.getElementById('modal-order-total-due').value); // Integer Paise

    // Convert input Rupees to integer Paise
    const cashAmountPaise = toPaise(document.getElementById('input-cash-amount').value);
    const onlineAmountPaise = toPaise(document.getElementById('input-online-amount').value);

    // Sum is calculated using safe integers
    const sumPaise = cashAmountPaise + onlineAmountPaise; 

    if (isNaN(cashAmountPaise) || isNaN(onlineAmountPaise) || cashAmountPaise < 0 || onlineAmountPaise < 0) {
        alert("Error: Please enter valid, non-negative numbers for both amounts.");
        return;
    }

    if (sumPaise !== totalDuePaise) { 
        alert(`❌ Validation Error! The total amount entered (Rs. ${formatPaiseToRupees(sumPaise)}) does not match the Total Due (Rs. ${formatPaiseToRupees(totalDuePaise)}). Please adjust the Cash amount and try again.`);
        return;
    }

    closeModal(); // Close modal upon successful validation
    processPayment(cashAmountPaise, onlineAmountPaise); // Pass integer Paise values
}


async function processPayment(cashAmountPaise, onlineAmountPaise) {
    const orderId = document.getElementById('modal-order-id').value;

    const originalOrder = ordersData.find(o => o.id === orderId);
    if (!originalOrder) {
        alert("Error: Original order data not found.");
        return;
    }
    
    // Convert all existing amounts to integer Paise
    const originalCashPaise = toPaise(originalOrder.cash_amount);
    const originalOnlinePaise = toPaise(originalOrder.online_amount);
    // Use Math.round for net total calculation
    const orderNetTotalPaise = Math.round(toPaise(originalOrder.total_amount) - toPaise(originalOrder.discount_amount));

    // Integer math is safe
    const newCashTotalPaise = originalCashPaise + cashAmountPaise;
    const newOnlineTotalPaise = originalOnlinePaise + onlineAmountPaise;
    const newTotalPaidPaise = newCashTotalPaise + newOnlineTotalPaise;

    let newStatus = 'paid';
    let newDueAmountPaise = 0;

    // PERFECT CALCULATION: Compare integer Paise values directly
    if (newTotalPaidPaise >= orderNetTotalPaise) { 
        newStatus = 'paid';
    } else if (newTotalPaidPaise > 0 && newTotalPaidPaise < orderNetTotalPaise) {
        newStatus = 'partially_paid';
        newDueAmountPaise = orderNetTotalPaise - newTotalPaidPaise;
    } else {
        // If payment somehow resulted in 0 paid and it was an open order, revert to served
        newStatus = 'served'; 
    }


    const { error } = await supabase
        .from('orders')
        .update({
            status: newStatus,
            // Convert back to Rupees (string/float) for database schema consistency
            cash_amount: formatPaiseToRupees(newCashTotalPaise), 
            online_amount: formatPaiseToRupees(newOnlineTotalPaise), 
            due_amount: formatPaiseToRupees(newDueAmountPaise) 
        })
        .eq('id', orderId);

    if (error) {
        console.error("Supabase Payment Error:", error);
        alert('❌ Failed to record payment: ' + error.message);
    } else {
        alert(`✅ Payment recorded successfully! Status updated to ${newStatus.toUpperCase().replace('_', ' ')}.`);
        await fetchOrders();
    }
}

function closeModal() {
    document.getElementById('payment-modal').style.display = 'none';
}


// Helper function for simple status updates (not paid)
async function updateStatusToPreparing(orderId) {
    const { error } = await supabase.from('orders').update({ status: 'preparing' }).eq('id', orderId);
    if (error) { alert('Failed to update status: ' + error.message); } else { await fetchOrders(); }
}

async function updateStatusToServed(orderId) {
    const order = ordersData.find(o => o.id === orderId);
    if (!order) {
        alert('Order not found.');
        return;
    }
    const currentItemCount = order.order_items ? order.order_items.length : 0;

    const { error } = await supabase
        .from('orders')
        .update({
            status: 'served',
            // CRITICAL FIX: Set served_item_count to the full current length when manually marking as ready/served
            served_item_count: currentItemCount 
        })
        .eq('id', orderId);

    if (error) {
        alert('Failed to update status: ' + error.message);
    } else {
        await fetchOrders();
    }
}

/**
 * Central function to show the modal for reducing/modifying items.
 */
function showModifyOrderModal(orderId) {
    const modal = document.getElementById('reduce-order-modal');
    const order = ordersData.find(o => o.id === orderId);
    if (!order) return;

    // Ensure the modal title is appropriate
    document.getElementById('reduce-modal-title').textContent = `Modify Order #${orderId.substring(0, 8)}`;
    
    // --- ADDED A BUTTON TO DELETE THE ENTIRE ORDER WITHIN THE MODAL ---
    const deleteButtonContainer = document.getElementById('reduce-modal-delete-container'); 
    if(deleteButtonContainer) {
        deleteButtonContainer.innerHTML = `
            <button onclick="deleteOrderPermanently('${orderId}')" 
                class="delete-order-btn">
                Permanently Delete ENTIRE Tab
            </button>
        `;
    }
    // ---------------------------------------------------------------------------

    document.getElementById('reduce-modal-order-id').value = orderId;
    const itemListDiv = document.getElementById('reduce-modal-item-list');
    itemListDiv.innerHTML = '';
    
    let currentTotalPaise = 0; 

    // Display items and current quantities
    order.order_items.forEach((item, index) => {
        // Convert item price to integer Paise
        const itemPricePaise = toPaise(item.price);
        const itemTotalPaise = item.qty * itemPricePaise;
        currentTotalPaise += itemTotalPaise;
        
        // Items that have been previously served/logged (Visual indicator)
        const isServed = order.served_item_count && index < order.served_item_count;
        
        const servedWarning = isServed 
            ? `<span class="served-item-warning">(Served/Old)</span>` 
            : '';
            
        // The input max value ensures we can only reduce, not increase.
        itemListDiv.innerHTML += `
            <div class="reduce-item-row" data-index="${index}">
                <span class="reduce-item-name">${item.item} ${servedWarning}</span>
                <span class="reduce-item-qty">${item.qty}</span>
                <div class="reduce-item-controls">
                    <input type="number" 
                       id="reduce-qty-${index}" 
                       value="${item.qty}" 
                       min="0" 
                       max="${item.qty}" 
                       data-index="${index}"
                       data-price-paise="${itemPricePaise}"
                       title="${isServed ? 'This item was already served, modify quantity carefully.' : 'Modify quantity or set to 0 to remove.'}">
                    <span id="reduction-price-${index}" style="width: 45%; text-align: right;">Rs. ${formatPaiseToRupees(itemTotalPaise)}</span>
                </div>
            </div>
        `;
    });

    itemListDiv.querySelectorAll('input[type="number"]').forEach(input => {
        input.addEventListener('input', updateReductionPreview);
    });

    document.getElementById('reduce-modal-current-total').textContent = `Rs. ${formatPaiseToRupees(currentTotalPaise)}`;
    document.getElementById('reduce-modal-new-total').textContent = `Rs. ${formatPaiseToRupees(currentTotalPaise)}`;

    modal.style.display = 'flex';
}

/**
 * ONLY triggered from INSIDE the Modify Modal when a full tab deletion is required.
 */
async function deleteOrderPermanently(orderId) {
    if (!confirm(`⚠️ FINAL WARNING: This action will permanently DELETE Order #${orderId.substring(0, 8)}... and ALL its history. Confirm to proceed.`)) {
        return;
    }
    
    closeReduceModal();
    
    const orderToCancel = ordersData.find(o => o.id === orderId);
    const tableNumber = orderToCancel ? orderToCancel.table_number : null;
    
    const { error: deleteError } = await supabase
        .from('orders')
        .delete()
        .eq('id', orderId);

    if (deleteError) {
        alert('Failed to delete order: ' + deleteError.message);
        return;
    }

    if (tableNumber) {
        // Optional: Clean up potential residual active orders for the table
        const { error: cleanupError } = await supabase
            .from('orders')
            .update({ status: 'cancelled' })
            .eq('table_number', tableNumber)
            .not('id', 'eq', orderId) 
            .not('status', 'in', '("paid", "cancelled")'); 

        if (cleanupError) {
            console.warn("Could not clean up duplicate active orders for table:", cleanupError.message);
        }
    }
    
    await fetchOrders();
    alert(`✅ Order #${orderId.substring(0, 8)}... permanently deleted.`);
}

// --- ITEM REDUCTION/RETURN LOGIC (Standard) ---

function updateReductionPreview(event) {
    const input = event.target;
    const index = input.dataset.index;
    const currentQty = parseInt(input.max);
    let newQty = parseInt(input.value) || 0;
    
    const pricePaise = parseInt(input.dataset.pricePaise);

    if (newQty > currentQty) newQty = currentQty;
    if (newQty < 0 || isNaN(newQty)) newQty = 0;
    input.value = newQty;

    document.getElementById(`reduction-price-${index}`).textContent = `Rs. ${formatPaiseToRupees(newQty * pricePaise)}`;

    // Recalculate global total
    const orderId = document.getElementById('reduce-modal-order-id').value;
    const order = ordersData.find(o => o.id === orderId);
    let newTotalPaise = 0;

    order.order_items.forEach((item, idx) => {
        const itemInput = document.getElementById(`reduce-qty-${idx}`);
        // Check if the input element exists before reading its data
        if (itemInput) { 
            const itemPricePaise = parseInt(itemInput.dataset.pricePaise); 
            const finalQty = parseInt(itemInput.value) || 0;
            
            newTotalPaise += finalQty * itemPricePaise;
        }
    });

    document.getElementById('reduce-modal-new-total').textContent = `Rs. ${formatPaiseToRupees(newTotalPaise)}`;
}


// 🔥 UPDATED FUNCTION: Includes logic to prompt for and save customer_message
async function processOrderReduction() {
    const orderId = document.getElementById('reduce-modal-order-id').value;
    const order = ordersData.find(o => o.id === orderId);

    let newItems = [];
    let newTotalAmountPaise = 0; 
    let itemsRemoved = false;
    let itemsQuantityChanged = false;
    let reductionMessage = null; // New variable for the customer message

    // Calculate amount paid (in integer Paise).
    const amountPaidPaise = toPaise(order.cash_amount) + toPaise(order.online_amount);

    // Loop through modal inputs and build the new items array
    order.order_items.forEach((item, index) => {
        const input = document.getElementById(`reduce-qty-${index}`);
        
        if (!input) return;

        const newQty = parseInt(input.value) || 0;
        const oldQty = item.qty;
        
        const itemPricePaise = parseInt(input.dataset.pricePaise); 

        if (newQty !== oldQty) {
            itemsQuantityChanged = true;
            if (newQty < oldQty) {
                // If quantity decreased, flag removal.
                itemsRemoved = true; 
            }
        }

        if (newQty > 0) {
            newItems.push({ 
                ...item, 
                qty: newQty, 
                price: parseFloat(formatPaiseToRupees(itemPricePaise)) 
            }); 
            
            newTotalAmountPaise += newQty * itemPricePaise;
        }
    });

    // Handle full deletion case (no change here)
    if (newItems.length === 0) {
        if (!confirm('Warning: Reducing all items will result in a ZERO bill. Do you want to cancel and delete the order instead?')) {
            return;
        }
        closeReduceModal();
        await deleteOrderPermanently(orderId);
        return;
    }
    
    // --- NEW: PROMPT FOR CUSTOMER MESSAGE IF ITEMS WERE MODIFIED ---
    if (itemsQuantityChanged) {
        let defaultMessage = "";
        
        if (itemsRemoved) {
             defaultMessage = "An item was removed/reduced from your tab due to unavailability or kitchen changes. Please review the updated bill.";
        } else {
             defaultMessage = "Your order was modified by the administration. Please check the updated items.";
        }
        
        const messageInput = prompt("Order items were modified. Please enter a message for the customer (leave blank for no message):", defaultMessage);
        
        if (messageInput !== null && messageInput.trim() !== "") {
            reductionMessage = messageInput.trim();
        }
    }
    // --- END OF NEW PROMPT ---

    // --- CRITICAL STATUS/DUE CALCULATION ---
    let newDueAmountPaise = 0;
    let newStatus; 
    let newServedCount = 0; 

    if (newTotalAmountPaise <= amountPaidPaise) {
         newStatus = 'paid';
         newDueAmountPaise = 0;
         
    } else {
         newDueAmountPaise = newTotalAmountPaise - amountPaidPaise;

         if (order.status === 'pending' || order.status === 'preparing' || order.status === 'served') {
             // If reducing items, assume the items that remain are now "served" or partially paid
             newStatus = amountPaidPaise > 0 ? 'partially_paid' : 'served';
         } 
         else {
             newStatus = 'partially_paid'; 
         }
         
         // CRITICAL FIX: Reset served_item_count to the NEW total length.
         newServedCount = newItems.length;
    }
    // --- END OF CRITICAL STATUS/DUE CALCULATION ---

    // Update Supabase
    const { error } = await supabase
        .from('orders')
        .update({
            order_items: newItems,
            total_amount: formatPaiseToRupees(newTotalAmountPaise),
            due_amount: formatPaiseToRupees(newDueAmountPaise),
            status: newStatus,
            served_item_count: newServedCount,
            // 🔥 NEW: Pass the message to the database
            customer_message: reductionMessage 
        })
        .eq('id', orderId);

    closeReduceModal();

    if (error) {
        alert('❌ Failed to reduce order items: ' + error.message);
    } else {
        alert(`✅ Order items and total amount updated successfully. New Status: ${newStatus.toUpperCase().replace('_', ' ')}.${reductionMessage ? ' Customer will see a notification.' : ''}`);
        await fetchOrders();
    }
}

function closeReduceModal() {
    document.getElementById('reduce-order-modal').style.display = 'none';
}


// --- 4. DAILY SUMMARY (Standard) ---

function updateDailySummary() {
    const dailyTotals = ordersData.reduce((totals, order) => {

        const isSales = order.status === 'paid';

        if (isSales) {
            // Convert everything to Paise (integer) for summation
            totals.total += toPaise(order.total_amount);
            totals.cash += toPaise(order.cash_amount);
            totals.online += toPaise(order.online_amount);
        }
        return totals;
    }, { total: 0, cash: 0, online: 0 }); // Initialize totals as integers

    const dailySummaryElement = document.getElementById('daily-summary');
    if (dailySummaryElement) {
        dailySummaryElement.innerHTML = `
            <strong>Total Sales (Paid Orders): Rs. ${formatPaiseToRupees(dailyTotals.total)}</strong><br>
            (Cash: Rs. ${formatPaiseToRupees(dailyTotals.cash)} | Online: Rs. ${formatPaiseToRupees(dailyTotals.online)})
        `;
    }
}


// --- 5. EXPORT FUNCTION (FULLY REVISED AND FIXED) ---

/**
 * Enhanced CSV export function to include all requested fields and sales totals.
 */
function exportOrders() {
    
    const exportableOrders = ordersData; 

    if (exportableOrders.length === 0) {
        alert("No orders to export for the selected date.");
        return;
    }

    // Calculate Summary Totals for the selected date's paid orders
    const dailyTotals = exportableOrders.reduce((totals, order) => {
        if (order.status === 'paid') {
            totals.total += toPaise(order.total_amount);
            totals.cash += toPaise(order.cash_amount);
            totals.online += toPaise(order.online_amount);
        }
        return totals;
    }, { total: 0, cash: 0, online: 0 });
    
    // Helper to safely format item list for CSV (handles quotes and commas)
    function formatItemsForCSV(items) {
        if (!items || items.length === 0) return 'N/A';
        const itemList = items.map(item => `${item.item} x${item.qty} @ Rs.${(item.price || 0).toFixed(2)}`).join('; ');
        // Enclose in quotes and escape internal quotes for safe CSV export
        return `"${itemList.replace(/"/g, '""')}"`;
    }

    // 2. Build the CSV Header: Now includes Date and Time split, and all columns in the correct order.
    let csv = "ID,Table Number,Date,Time,Status,Net Total,Discount,Cash Paid,Online Paid,Due Amount,Items List,Admin Message\n";

    // 3. Build the CSV Rows (Order Data)
    exportableOrders.forEach(order => {
        // Extract Date and Time separately
        const createdDate = new Date(order.created_at);
        const orderDate = createdDate.toLocaleDateString(); 
        const orderTime = createdDate.toLocaleTimeString(); 

        // CRITICAL: Order MUST match the header above (ID, Table, Date, Time, Status, Net Total, Discount...)
        const row = [
            order.id,
            order.table_number,
            orderDate,
            orderTime,
            order.status.toUpperCase().replace('_', ' '),
            (order.total_amount || 0), // This is the Net Total before discount
            (order.discount_amount || 0),
            (order.cash_amount || 0),
            (order.online_amount || 0),
            (order.due_amount || 0),
            formatItemsForCSV(order.order_items),
            `"${(order.customer_message || '').replace(/"/g, '""')}"`
        ].join(',');

        csv += row + "\n";
    });

    // 4. Add the Summary Totals at the end
    csv += "\n\n";
    csv += "--- DAILY SALES SUMMARY ---\n";
    csv += `Total Sales (Paid Orders),Rs. ${formatPaiseToRupees(dailyTotals.total)}\n`;
    csv += `Cash Collected,Rs. ${formatPaiseToRupees(dailyTotals.cash)}\n`;
    csv += `Online Payments,Rs. ${formatPaiseToRupees(dailyTotals.online)}\n`;


    // 5. Trigger the Download (same as before)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    
    const selectedDate = document.getElementById('date-filter').value;
    a.href = url;
    a.download = `orders_export_${selectedDate}.csv`; 
    
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// --- 6. MENU MANAGEMENT FUNCTIONS (Standard) ---

async function fetchMenuForAdmin() {
    const { data: menu, error } = await supabase
        .from('menus')
        .select('*')
        .order('category, item_name', { ascending: true });

    if (error) {
        console.error('Error fetching menu for admin:', error);
        return;
    }
    menuCache = menu;
    renderMenuManagement(menu);
}

function renderMenuManagement(menu) {
    const menuList = document.getElementById('menu-list');
    if (!menuList) return;
    menuList.innerHTML = '';

    menu.forEach(item => {
        const row = menuList.insertRow();
        row.dataset.itemId = item.id;

        const safeItemName = item.item_name.replace(/'/g, "\\'");
        const displayCategory = standardizeCategoryName(item.category);

        row.innerHTML = `
            <td>${item.item_name} ${item.is_special ? '✨' : ''}</td>
            <td>${displayCategory}</td>
            <td>Rs. ${item.price.toFixed(2)}</td>
            <td>${item.is_available ? '✅ Yes' : '❌ No'}</td>
            <td>
                <button onclick="showEditModal('${item.id}')" style="background-color: #3498db; margin-right: 5px;">Edit</button>
                <button onclick="deleteMenuItem('${item.id}', '${safeItemName}')" style="background-color: #e74c3c;">Delete</button>
            </td>
        `;
    });
}

function showEditModal(itemId) {
    const item = menuCache.find(i => i.id === itemId);

    if (!item) {
        alert('Item data not found in cache.');
        return;
    }

    document.getElementById('edit-item-id').value = item.id;
    document.getElementById('edit-item-name').value = item.item_name;
    document.getElementById('edit-item-category').value = standardizeCategoryName(item.category);
    document.getElementById('edit-item-price').value = item.price.toFixed(2);
    document.getElementById('edit-item-available').checked = item.is_available;

    document.getElementById('edit-item-special').checked = item.is_special;

    document.getElementById('edit-menu-modal').style.display = 'flex';
}

function closeEditModal() {
    document.getElementById('edit-menu-modal').style.display = 'none';
}


async function processEdit() {
    const itemId = document.getElementById('edit-item-id').value;
    const newName = document.getElementById('edit-item-name').value.trim();
    const newCategory = document.getElementById('edit-item-category').value.trim();
    const newPrice = parseFloat(document.getElementById('edit-item-price').value);
    const isAvailable = document.getElementById('edit-item-available').checked;

    const isSpecial = document.getElementById('edit-item-special').checked;

    if (!newName || !newCategory || isNaN(newPrice) || newPrice <= 0) {
        alert('Please ensure Name, Category are valid, and Price is greater than zero.');
        return;
    }
    
    // Ensure the price is saved to the DB rounded to two decimal places
    const cleanPrice = newPrice.toFixed(2);

    const databaseCategory = newCategory.toLowerCase();

    const updates = {
        item_name: newName,
        category: databaseCategory,
        price: cleanPrice, // Use the cleaned price
        is_available: isAvailable,
        is_special: isSpecial
    };

    closeEditModal();

    const { error } = await supabase
        .from('menus')
        .update(updates)
        .eq('id', itemId);

    if (error) {
        alert('❌ Failed to update menu item: ' + error.message);
    } else {
        alert(`✅ Menu item updated successfully!`);
        await fetchMenuForAdmin();
    }
}

async function deleteMenuItem(itemId, itemName) {
    if (!confirm(`Are you sure you want to PERMANENTLY delete the item: ${itemName}?`)) {
        return;
    }

    const { error } = await supabase
        .from('menus')
        .delete()
        .eq('id', itemId);

    if (error) {
        console.error('Supabase Delete Error:', error);
        alert('❌ Failed to delete menu item: ' + error.message);
    } else {
        alert(`✅ Item "${itemName}" deleted successfully!`);
        await fetchMenuForAdmin();
    }
}

async function handleNewItemCreation(e) {
    e.preventDefault();

    const form = e.target;
    const messageEl = document.getElementById('menu-management-message');

    const itemName = document.getElementById('new-item-name').value.trim();
    const category = document.getElementById('new-item-category').value.trim();
    const price = parseFloat(document.getElementById('new-item-price').value);
    const isAvailable = document.getElementById('new-item-available').checked;

    const isSpecial = document.getElementById('new-item-special').checked || false;

    if (!itemName || !category || isNaN(price) || price <= 0) {
        messageEl.className = 'error';
        messageEl.textContent = '❌ Please fill out all fields with valid data.';
        return;
    }
    
    // Ensure the price is saved to the DB rounded to two decimal places
    const cleanPrice = price.toFixed(2);

    const databaseCategory = category.toLowerCase();

    messageEl.textContent = 'Adding item...';
    messageEl.className = '';

    const { error } = await supabase
        .from('menus')
        .insert([
            {
                item_name: itemName,
                category: databaseCategory,
                price: cleanPrice, // Use the cleaned price
                is_available: isAvailable,
                is_special: isSpecial
            }
        ]);

    if (error) {
        messageEl.className = 'error';
        if (error.code === '23505') {
            messageEl.textContent = `❌ Failed to add item: Item name "${itemName}" already exists.`;
        } else {
            messageEl.textContent = `❌ Failed to add item: ${error.message}`;
        }
    } else {
        messageEl.className = 'success';
        messageEl.textContent = `✅ Item "${itemName}" added successfully!`;
        form.reset();
        await fetchMenuForAdmin();
    }
}

// --- 7. REALTIME NOTIFICATION SYSTEM (Standard) ---

function triggerNewOrderNotification(order, type) {
    if (Notification.permission !== 'granted') {
        Notification.requestPermission();
        return;
    }

    const bodyText = type === '🔔 NEW ORDER'
        ? `New Order for Table ${order.table_number}. Total: Rs. ${formatPaiseToRupees(toPaise(order.total_amount))}`
        : `Table ${order.table_number} added more items to their open tab!`;

    new Notification(type, {
        body: bodyText,
        icon: '/favicon.ico'
    });
}


// Start the dashboard logic if on dashboard page
if (document.getElementById('orders-table')) {
    document.addEventListener('DOMContentLoaded', initDashboard);
}
