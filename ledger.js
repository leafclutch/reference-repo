/**
 * ledger.js - Customer Credit (Udhaar) Management System
 * Fixes the Paise vs Rupee calculation and manages Customer Ledger.
 */

/**
 * UI: Opens the Credit inputs within the existing Payment Modal
 */
function ui_openCreditInputs() {
    const ledgerArea = document.getElementById('ledger-input-area');
    const mixedArea = document.getElementById('both-payment-inputs');
    
    if (ledgerArea) {
        ledgerArea.style.display = 'block';
    }
    if (mixedArea) {
        mixedArea.style.display = 'none';
    }
    
    const phoneInput = document.getElementById('ledger-phone');
    if (phoneInput) phoneInput.focus();
}

/**
 * UI: Helper for the purple button in the table rows
 */
function showCreditFromTable(orderId, amountPaise) {
    if (typeof showPaymentModal === "function") {
        // We pass the amountPaise directly
        showPaymentModal(orderId, amountPaise, amountPaise);
        ui_openCreditInputs();
    } else {
        console.error("Critical Error: showPaymentModal function not found in admin.js");
    }
}

/**
 * CORE LOGIC: Processes the actual database update for Credit/Ledger
 */
async function logic_processCredit() {
    const orderId = document.getElementById('modal-order-id').value;
    
    // 1. MATH FIX: Your system works in Paise (e.g., 40000 for Rs. 400).
    // We get the Paise value from the modal and convert to Rupees for the Ledger.
    const rawPaise = parseFloat(document.getElementById('modal-order-total-due').value) || 0;
    const amountInRupees = rawPaise / 100; 

    const phone = document.getElementById('ledger-phone').value.trim();
    const name = document.getElementById('ledger-name').value.trim();

    if (!phone || phone.length < 7) {
        alert("⚠️ Please enter a valid Customer Phone Number.");
        return;
    }
    if (!name) {
        alert("⚠️ Please enter the Customer's Name.");
        return;
    }

    try {
        // STEP 1: Find or Create the Customer Account
        let { data: customer, error: fetchError } = await supabase
            .from('customers')
            .select('total_due')
            .eq('phone_number', phone)
            .maybeSingle();

        if (fetchError) throw fetchError;

        let currentDue = 0;
        if (!customer) {
            // New Customer: Create profile
            const { data: newCust, error: cError } = await supabase
                .from('customers')
                .insert([{ 
                    phone_number: phone, 
                    full_name: name, 
                    total_due: 0 
                }])
                .select().single();
            
            if (cError) throw cError;
            currentDue = 0;
        } else {
            // Existing Customer: Use their current balance
            currentDue = parseFloat(customer.total_due || 0);
        }

        // STEP 2: Calculate New Balance and Update Customer Table
        const newBalance = currentDue + amountInRupees;
        const { error: uError } = await supabase
            .from('customers')
            .update({ total_due: newBalance })
            .eq('phone_number', phone);

        if (uError) throw uError;

        // STEP 3: Update the Order Status
        // NOTE: Ensure you have run the SQL to allow the 'credit' status!
        const { error: orderError } = await supabase
            .from('orders')
            .update({ 
                status: 'credit', 
                customer_phone: phone,
                payment_details: `Added to ledger for ${name} (Rs. ${amountInRupees.toFixed(2)})`
            })
            .eq('id', orderId);

        if (orderError) throw orderError;

        // STEP 4: Success Feedback
        alert(`✅ Success!\n\nRs. ${amountInRupees.toFixed(2)} added to ${name}'s ledger.\nNew Account Balance: Rs. ${newBalance.toFixed(2)}`);
        
        // Cleanup and Refresh
        if (typeof closeModal === "function") {
            closeModal();
        } else {
            document.getElementById('payment-modal').style.display = 'none';
        }

        if (typeof fetchOrders === "function") {
            await fetchOrders();
        }

    } catch (err) {
        console.error("Ledger System Error:", err);
        alert(`❌ Error: ${err.message}`);
    }
}