/**
 * ==============================================================================
 * File: js/supabase-backend.js
 * Author: DreamNest Engineering Team
 * Description: Complete Supabase Backend Integration for DreamNest:
 *              - Real User Authentication (Username/Email + Password, Sign Up, Sign Out)
 *              - Cloud Sync for Wishlist & Compare Queue (public.saved_properties)
 *              - Real Database Persistence for Customer Reviews (public.reviews)
 *              - Real Database Persistence for Site Tour Bookings (public.tour_bookings)
 *              - Universal Auth Modal & Account/Bookings Dashboard Modal
 * ==============================================================================
 */

(function () {
    'use strict';

    var SUPABASE_URL = 'https://okeuvmndnmrtxmpolpvf.supabase.co';
    var SUPABASE_ANON_KEY = 'sb_publishable_qh9PAD6paQkhpPY10KsGEQ_7UxJb1Dh';

    var client = null;
    var currentUser = null;
    var currentProfile = null;
    var authListeners = [];
    var isInitialized = false;
    var isSyncingFromCloud = false;

    // --------------------------------------------------------------------------
    // 1. CLIENT INITIALIZATION
    // --------------------------------------------------------------------------

    function getClient() {
        if (client) return client;
        if (typeof window.supabase !== 'undefined' && typeof window.supabase.createClient === 'function') {
            try {
                client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
                    auth: {
                        persistSession: true,
                        autoRefreshToken: true,
                        detectSessionInUrl: true
                    }
                });
            } catch (err) {
                console.error('[SupabaseBackend] Client creation error:', err);
            }
        }
        return client;
    }

    function escapeHtml(str) {
        var div = document.createElement('div');
        div.appendChild(document.createTextNode(String(str == null ? '' : str)));
        return div.innerHTML;
    }

    function showToast(msg, type) {
        if (window.UIUtils && typeof window.UIUtils.showToast === 'function') {
            window.UIUtils.showToast(msg, type || 'info');
        }
    }

    function formatFriendlyError(err) {
        if (!err) return 'Something went wrong. Please try again.';
        var msg = err.message || String(err);
        if (msg.indexOf('Could not find the table') !== -1 || msg.indexOf('relation') !== -1 && msg.indexOf('does not exist') !== -1 || msg.indexOf('Could not find the function') !== -1) {
            return 'Database tables are not set up yet. Please run supabase_schema.sql in your Supabase SQL Editor.';
        }
        if (msg.indexOf('Invalid login credentials') !== -1) {
            return 'Incorrect username/email or password. Please try again.';
        }
        if (msg.indexOf('Email not confirmed') !== -1) {
            return 'Please confirm your email address via the link sent to your inbox before logging in.';
        }
        if (msg.indexOf('User already registered') !== -1 || msg.indexOf('already been registered') !== -1) {
            return 'An account with this email already exists. Try logging in instead.';
        }
        if (msg.indexOf('profiles_username_lower_uidx') !== -1 || msg.indexOf('duplicate key') !== -1) {
            return 'That username is already taken. Please choose a different username.';
        }
        return msg;
    }

    // --------------------------------------------------------------------------
    // 2. AUTH STATE & PROFILE MANAGEMENT
    // --------------------------------------------------------------------------

    function notifyAuthChanged() {
        updateNavbarAuthUI();
        for (var i = 0; i < authListeners.length; i++) {
            try {
                authListeners[i](currentUser, currentProfile);
            } catch (err) {
                console.error('[SupabaseBackend] Auth listener error:', err);
            }
        }
    }

    function onAuthChange(callback) {
        if (typeof callback === 'function') {
            authListeners.push(callback);
            if (isInitialized) {
                try {
                    callback(currentUser, currentProfile);
                } catch (err) {
                    console.error('[SupabaseBackend] Immediate auth listener error:', err);
                }
            }
        }
    }

    async function fetchProfile(user) {
        var sb = getClient();
        if (!sb || !user) return null;

        try {
            var res = await sb
                .from('profiles')
                .select('*')
                .eq('id', user.id)
                .maybeSingle();

            if (res.error) {
                console.warn('[SupabaseBackend] Profile fetch warning:', res.error.message);
                return buildFallbackProfile(user);
            }

            if (res.data) {
                currentProfile = res.data;
                return currentProfile;
            }

            // Create profile row if missing (e.g. trigger wasn't active during signup)
            var fallback = buildFallbackProfile(user);
            var ins = await sb.from('profiles').upsert({
                id: user.id,
                username: fallback.username,
                full_name: fallback.full_name,
                email: fallback.email,
                role: fallback.role
            }).select().maybeSingle();

            currentProfile = (ins && ins.data) ? ins.data : fallback;
            return currentProfile;
        } catch (err) {
            console.warn('[SupabaseBackend] Profile fetch exception:', err);
            currentProfile = buildFallbackProfile(user);
            return currentProfile;
        }
    }

    function buildFallbackProfile(user) {
        var meta = (user && user.user_metadata) ? user.user_metadata : {};
        var email = (user && user.email) ? user.email : '';
        var username = meta.username || (email ? email.split('@')[0] : 'member');
        return {
            id: user ? user.id : null,
            username: username,
            full_name: meta.full_name || username,
            email: email,
            role: meta.role || 'Homebuyer',
            phone: ''
        };
    }

    async function signUp(payload) {
        var sb = getClient();
        if (!sb) throw new Error('Supabase client is not loaded.');

        var username = (payload.username || '').trim();
        var fullName = (payload.fullName || '').trim();
        var email = (payload.email || '').trim().toLowerCase();
        var role = (payload.role || 'Homebuyer').trim();
        var password = payload.password || '';

        if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) {
            throw new Error('Username must be 3–24 characters using only letters, numbers, and underscores.');
        }
        if (fullName.length < 2) {
            throw new Error('Please enter your full name (at least 2 characters).');
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            throw new Error('Please enter a valid email address.');
        }
        if (password.length < 6) {
            throw new Error('Password must be at least 6 characters long.');
        }

        // Check username availability
        var availRes = await sb.rpc('is_username_available', { p_username: username });
        if (availRes.error) {
            throw new Error(formatFriendlyError(availRes.error));
        }
        if (availRes.data === false) {
            throw new Error('Username "@' + username + '" is already taken. Please pick another.');
        }

        var signUpRes = await sb.auth.signUp({
            email: email,
            password: password,
            options: {
                data: {
                    username: username,
                    full_name: fullName,
                    role: role
                }
            }
        });

        if (signUpRes.error) {
            throw new Error(formatFriendlyError(signUpRes.error));
        }

        var user = signUpRes.data ? signUpRes.data.user : null;
        var session = signUpRes.data ? signUpRes.data.session : null;

        if (session && user) {
            currentUser = user;
            await fetchProfile(user);
            await syncSavedFromCloud();
            notifyAuthChanged();
            return { user: user, session: session, needsConfirmation: false };
        }

        return { user: user, session: null, needsConfirmation: true };
    }

    async function signIn(payload) {
        var sb = getClient();
        if (!sb) throw new Error('Supabase client is not loaded.');

        var identifier = (payload.identifier || '').trim();
        var password = payload.password || '';

        if (!identifier) {
            throw new Error('Please enter your username or email.');
        }
        if (!password) {
            throw new Error('Please enter your password.');
        }

        var loginEmail = identifier.toLowerCase();
        if (identifier.indexOf('@') === -1) {
            var rpcRes = await sb.rpc('get_login_email', { p_identifier: identifier });
            if (rpcRes.error) {
                throw new Error(formatFriendlyError(rpcRes.error));
            }
            if (!rpcRes.data) {
                throw new Error('No account found with username "@' + identifier + '".');
            }
            loginEmail = rpcRes.data;
        }

        var res = await sb.auth.signInWithPassword({
            email: loginEmail,
            password: password
        });

        if (res.error) {
            throw new Error(formatFriendlyError(res.error));
        }

        currentUser = res.data.user;
        await fetchProfile(currentUser);
        await syncSavedFromCloud();
        notifyAuthChanged();

        return res.data;
    }

    async function signOut() {
        var sb = getClient();
        if (sb) {
            await sb.auth.signOut();
        }
        currentUser = null;
        currentProfile = null;

        isSyncingFromCloud = true;
        try {
            if (window.StorageState) {
                if (typeof window.StorageState.replaceFavoritesFromCloud === 'function') {
                    window.StorageState.replaceFavoritesFromCloud([]);
                }
                if (typeof window.StorageState.replaceCompareFromCloud === 'function') {
                    window.StorageState.replaceCompareFromCloud([]);
                }
            }
        } finally {
            isSyncingFromCloud = false;
        }

        notifyAuthChanged();
        closeAccountModal();
        showToast('Signed out of DreamNest.', 'info');
    }

    async function updateProfile(updates) {
        var sb = getClient();
        if (!sb || !currentUser) throw new Error('You must be logged in to update your profile.');

        var payload = {
            full_name: (updates.fullName || '').trim(),
            phone: (updates.phone || '').trim(),
            role: (updates.role || 'Homebuyer').trim(),
            updated_at: new Date().toISOString()
        };

        if (payload.full_name.length < 2) {
            throw new Error('Full name must be at least 2 characters.');
        }

        var res = await sb
            .from('profiles')
            .update(payload)
            .eq('id', currentUser.id)
            .select()
            .single();

        if (res.error) {
            throw new Error(formatFriendlyError(res.error));
        }

        currentProfile = res.data;
        notifyAuthChanged();
        return currentProfile;
    }

    // --------------------------------------------------------------------------
    // 3. CLOUD SYNC: WISHLIST & COMPARE QUEUE
    // --------------------------------------------------------------------------

    async function syncSavedFromCloud() {
        var sb = getClient();
        if (!sb || !currentUser || !window.StorageState) return;

        try {
            var res = await sb
                .from('saved_properties')
                .select('property_id, list_type')
                .eq('user_id', currentUser.id);

            if (res.error) {
                console.warn('[SupabaseBackend] Cloud saved fetch skipped:', res.error.message);
                return;
            }

            var cloudFavs = [];
            var cloudCompare = [];
            (res.data || []).forEach(function (row) {
                if (row.list_type === 'favorite') cloudFavs.push(row.property_id);
                if (row.list_type === 'compare') cloudCompare.push(row.property_id);
            });

            // Merge any local guest bookmarks into cloud seamlessly
            var localFavs = window.StorageState.getFavorites();
            var localCompare = window.StorageState.getCompareList();

            var toUpload = [];
            localFavs.forEach(function (id) {
                if (cloudFavs.indexOf(id) === -1) {
                    cloudFavs.push(id);
                    toUpload.push({ user_id: currentUser.id, property_id: id, list_type: 'favorite' });
                }
            });
            localCompare.forEach(function (id) {
                if (cloudCompare.indexOf(id) === -1 && cloudCompare.length < 3) {
                    cloudCompare.push(id);
                    toUpload.push({ user_id: currentUser.id, property_id: id, list_type: 'compare' });
                }
            });

            if (toUpload.length > 0) {
                await sb.from('saved_properties').upsert(toUpload, {
                    onConflict: 'user_id,property_id,list_type',
                    ignoreDuplicates: true
                });
            }

            isSyncingFromCloud = true;
            if (typeof window.StorageState.replaceFavoritesFromCloud === 'function') {
                window.StorageState.replaceFavoritesFromCloud(cloudFavs);
            }
            if (typeof window.StorageState.replaceCompareFromCloud === 'function') {
                window.StorageState.replaceCompareFromCloud(cloudCompare);
            }
        } catch (err) {
            console.warn('[SupabaseBackend] Saved sync error:', err);
        } finally {
            isSyncingFromCloud = false;
        }
    }

    async function syncFavoriteChange(propertyId, isSaved) {
        if (isSyncingFromCloud) return;
        var sb = getClient();
        if (!sb || !currentUser) return;

        var id = parseInt(propertyId, 10);
        if (isNaN(id)) return;

        try {
            if (isSaved) {
                await sb.from('saved_properties').upsert({
                    user_id: currentUser.id,
                    property_id: id,
                    list_type: 'favorite'
                }, { onConflict: 'user_id,property_id,list_type', ignoreDuplicates: true });
            } else {
                await sb.from('saved_properties')
                    .delete()
                    .eq('user_id', currentUser.id)
                    .eq('property_id', id)
                    .eq('list_type', 'favorite');
            }
        } catch (err) {
            console.warn('[SupabaseBackend] Favorite sync error:', err);
        }
    }

    async function syncClearList(listType) {
        if (isSyncingFromCloud) return;
        var sb = getClient();
        if (!sb || !currentUser) return;

        try {
            await sb.from('saved_properties')
                .delete()
                .eq('user_id', currentUser.id)
                .eq('list_type', listType);
        } catch (err) {
            console.warn('[SupabaseBackend] Clear list sync error:', err);
        }
    }

    async function syncCompareChange(propertyId, isAdded) {
        if (isSyncingFromCloud) return;
        var sb = getClient();
        if (!sb || !currentUser) return;

        var id = parseInt(propertyId, 10);
        if (isNaN(id)) return;

        try {
            if (isAdded) {
                await sb.from('saved_properties').upsert({
                    user_id: currentUser.id,
                    property_id: id,
                    list_type: 'compare'
                }, { onConflict: 'user_id,property_id,list_type', ignoreDuplicates: true });
            } else {
                await sb.from('saved_properties')
                    .delete()
                    .eq('user_id', currentUser.id)
                    .eq('property_id', id)
                    .eq('list_type', 'compare');
            }
        } catch (err) {
            console.warn('[SupabaseBackend] Compare sync error:', err);
        }
    }

    // --------------------------------------------------------------------------
    // 4. CUSTOMER REVIEWS DATABASE API
    // --------------------------------------------------------------------------

    async function getReviews() {
        var sb = getClient();
        if (!sb) return [];
        try {
            var res = await sb
                .from('reviews')
                .select('id, user_id, author_name, author_username, city, rating, feedback, created_at')
                .order('created_at', { ascending: false })
                .limit(25);

            if (res.error) {
                console.warn('[SupabaseBackend] Reviews load error:', res.error.message);
                return [];
            }
            return res.data || [];
        } catch (err) {
            console.warn('[SupabaseBackend] Reviews exception:', err);
            return [];
        }
    }

    async function submitReview(reviewData) {
        var sb = getClient();
        if (!sb) throw new Error('Supabase client not initialized.');
        if (!currentUser) {
            throw new Error('Please log in to publish a verified review.');
        }

        var payload = {
            user_id: currentUser.id,
            author_name: (reviewData.name || (currentProfile ? currentProfile.full_name : '') || 'Verified User').trim(),
            author_username: (currentProfile && currentProfile.username) ? currentProfile.username : 'member',
            city: (reviewData.city || 'Verified Buyer').trim(),
            rating: parseInt(reviewData.rating, 10) || 5,
            feedback: (reviewData.feedback || '').trim()
        };

        var res = await sb
            .from('reviews')
            .insert(payload)
            .select()
            .single();

        if (res.error) {
            throw new Error(formatFriendlyError(res.error));
        }
        return res.data;
    }

    // --------------------------------------------------------------------------
    // 5. TOUR BOOKINGS DATABASE API
    // --------------------------------------------------------------------------

    async function submitBooking(bookingData) {
        var sb = getClient();
        if (!sb) return { savedToCloud: false };

        try {
            var payload = {
                user_id: currentUser ? currentUser.id : null,
                booking_ref: bookingData.bookingRef,
                property_id: bookingData.propertyId ? parseInt(bookingData.propertyId, 10) : null,
                property_title: bookingData.propertyTitle || 'Selected DreamNest Listing',
                visitor_name: bookingData.visitorName,
                visitor_email: bookingData.visitorEmail,
                visitor_phone: bookingData.visitorPhone,
                visit_date: bookingData.visitDate,
                time_slot: bookingData.timeSlot || 'Morning (10:00 AM - 1:00 PM)',
                notes: bookingData.notes || '',
                status: 'Confirmed'
            };

            var res = await sb.from('tour_bookings').insert(payload);
            if (res.error) {
                console.warn('[SupabaseBackend] Booking cloud save warning:', res.error.message);
                return { savedToCloud: false, error: res.error.message };
            }
            return { savedToCloud: true };
        } catch (err) {
            console.warn('[SupabaseBackend] Booking cloud save exception:', err);
            return { savedToCloud: false, error: err.message };
        }
    }

    async function getMyBookings() {
        var sb = getClient();
        if (!sb || !currentUser) return [];

        var res = await sb
            .from('tour_bookings')
            .select('*')
            .eq('user_id', currentUser.id)
            .order('created_at', { ascending: false });

        if (res.error) {
            throw new Error(formatFriendlyError(res.error));
        }
        return res.data || [];
    }

    async function cancelBooking(bookingId) {
        var sb = getClient();
        if (!sb || !currentUser) throw new Error('Not authenticated');

        var res = await sb
            .from('tour_bookings')
            .update({ status: 'Cancelled' })
            .eq('id', bookingId)
            .eq('user_id', currentUser.id)
            .select()
            .single();

        if (res.error) {
            throw new Error(formatFriendlyError(res.error));
        }
        return res.data;
    }

    // --------------------------------------------------------------------------
    // 6. UNIVERSAL NAVBAR AUTH BUTTON & MODALS
    // --------------------------------------------------------------------------

    function ensureNavbarAuthContainer() {
        var navActions = document.querySelector('.nav-actions');
        if (!navActions) return null;

        var existing = document.getElementById('navAuthSlot');
        if (existing) return existing;

        var slot = document.createElement('div');
        slot.id = 'navAuthSlot';
        slot.className = 'nav-auth-slot';

        var mobileToggle = document.getElementById('mobileMenuToggleBtn');
        if (mobileToggle && mobileToggle.parentNode === navActions) {
            navActions.insertBefore(slot, mobileToggle);
        } else {
            navActions.appendChild(slot);
        }
        return slot;
    }

    function updateNavbarAuthUI() {
        var slot = ensureNavbarAuthContainer();
        if (!slot) return;

        if (currentUser && currentProfile) {
            var displayName = currentProfile.username || 'Member';
            var initials = (currentProfile.full_name || displayName)
                .split(' ')
                .map(function (w) { return w[0] || ''; })
                .slice(0, 2)
                .join('')
                .toUpperCase() || 'U';

            slot.innerHTML =
                '<button type="button" class="nav-user-pill" id="navAccountBtn" title="Manage account & scheduled tours">' +
                    '<span class="nav-user-avatar">' + escapeHtml(initials) + '</span>' +
                    '<span class="nav-user-handle">@' + escapeHtml(displayName) + '</span>' +
                '</button>';

            var accBtn = document.getElementById('navAccountBtn');
            if (accBtn) {
                accBtn.addEventListener('click', openAccountModal);
            }
        } else {
            slot.innerHTML =
                '<button type="button" class="nav-signin-btn" id="navSignInBtn" title="Log in or create an account">' +
                    '<span class="nav-signin-icon">👤</span>' +
                    '<span class="nav-signin-text">Sign In</span>' +
                '</button>';

            var signInBtn = document.getElementById('navSignInBtn');
            if (signInBtn) {
                signInBtn.addEventListener('click', function () {
                    openAuthModal('login');
                });
            }
        }
    }

    function injectAuthAndAccountModals() {
        if (!document.getElementById('dreamnestAuthModal')) {
            var authWrap = document.createElement('div');
            authWrap.id = 'dreamnestAuthModal';
            authWrap.className = 'dn-auth-overlay';
            authWrap.innerHTML =
                '<div class="dn-auth-dialog" role="dialog" aria-modal="true" aria-labelledby="dnAuthTitle">' +
                    '<div class="dn-auth-header">' +
                        '<div>' +
                            '<span class="dn-auth-brand">🏰 DreamNest Account</span>' +
                            '<h3 id="dnAuthTitle" class="dn-auth-title">Welcome Back</h3>' +
                        '</div>' +
                        '<button type="button" class="dn-auth-close" id="dnAuthCloseBtn" aria-label="Close authentication modal">&times;</button>' +
                    '</div>' +

                    '<div class="dn-auth-tabs">' +
                        '<button type="button" class="dn-auth-tab is-active" data-auth-tab="login">Log In</button>' +
                        '<button type="button" class="dn-auth-tab" data-auth-tab="signup">Create Account</button>' +
                    '</div>' +

                    '<div id="dnAuthAlert" class="dn-auth-alert" style="display: none;"></div>' +

                    '<!-- LOG IN FORM -->' +
                    '<form id="dnLoginForm" class="dn-auth-form is-active">' +
                        '<div class="dn-auth-field">' +
                            '<label for="dnLoginIdentifier">Username or Email *</label>' +
                            '<input type="text" id="dnLoginIdentifier" placeholder="e.g. rahul_sharma or rahul@gmail.com" autocomplete="username" required />' +
                        '</div>' +
                        '<div class="dn-auth-field">' +
                            '<label for="dnLoginPassword">Password *</label>' +
                            '<div class="dn-password-wrap">' +
                                '<input type="password" id="dnLoginPassword" placeholder="Enter your password" autocomplete="current-password" required />' +
                                '<button type="button" class="dn-toggle-pw" data-pw-target="dnLoginPassword" aria-label="Show password">👁️</button>' +
                            '</div>' +
                        '</div>' +
                        '<button type="submit" class="btn btn--primary btn--md dn-auth-submit" id="dnLoginSubmitBtn">Log In to DreamNest</button>' +
                        '<p class="dn-auth-switch-hint">New to DreamNest? <a href="#" id="dnSwitchToSignup">Create a free account</a></p>' +
                    '</form>' +

                    '<!-- CREATE ACCOUNT FORM -->' +
                    '<form id="dnSignupForm" class="dn-auth-form">' +
                        '<div class="dn-auth-row">' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupUsername">Username *</label>' +
                                '<input type="text" id="dnSignupUsername" placeholder="e.g. anmol_k5" pattern="[A-Za-z0-9_]{3,24}" required />' +
                            '</div>' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupFullName">Full Name *</label>' +
                                '<input type="text" id="dnSignupFullName" placeholder="e.g. Anmol Kumar" required />' +
                            '</div>' +
                        '</div>' +
                        '<div class="dn-auth-row">' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupEmail">Email Address *</label>' +
                                '<input type="email" id="dnSignupEmail" placeholder="e.g. you@gmail.com" autocomplete="email" required />' +
                            '</div>' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupRole">I am a *</label>' +
                                '<select id="dnSignupRole">' +
                                    '<option value="Homebuyer">Homebuyer</option>' +
                                    '<option value="Investor">Real Estate Investor</option>' +
                                    '<option value="Tenant">Tenant / Renter</option>' +
                                '</select>' +
                            '</div>' +
                        '</div>' +
                        '<div class="dn-auth-row">' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupPassword">Password (min 6 chars) *</label>' +
                                '<div class="dn-password-wrap">' +
                                    '<input type="password" id="dnSignupPassword" placeholder="Min 6 characters" minlength="6" autocomplete="new-password" required />' +
                                    '<button type="button" class="dn-toggle-pw" data-pw-target="dnSignupPassword" aria-label="Show password">👁️</button>' +
                                '</div>' +
                            '</div>' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnSignupPasswordConfirm">Confirm Password *</label>' +
                                '<input type="password" id="dnSignupPasswordConfirm" placeholder="Repeat password" minlength="6" autocomplete="new-password" required />' +
                            '</div>' +
                        '</div>' +
                        '<button type="submit" class="btn btn--primary btn--md dn-auth-submit" id="dnSignupSubmitBtn">Create Account</button>' +
                        '<p class="dn-auth-switch-hint">Already have an account? <a href="#" id="dnSwitchToLogin">Log in here</a></p>' +
                    '</form>' +
                '</div>';

            document.body.appendChild(authWrap);
            bindAuthModalEvents();
        }

        if (!document.getElementById('dreamnestAccountModal')) {
            var accWrap = document.createElement('div');
            accWrap.id = 'dreamnestAccountModal';
            accWrap.className = 'dn-auth-overlay';
            accWrap.innerHTML =
                '<div class="dn-auth-dialog dn-account-dialog" role="dialog" aria-modal="true" aria-labelledby="dnAccTitle">' +
                    '<div class="dn-auth-header">' +
                        '<div>' +
                            '<span class="dn-auth-brand" id="dnAccHandleBadge">@member</span>' +
                            '<h3 id="dnAccTitle" class="dn-auth-title">My DreamNest Account</h3>' +
                        '</div>' +
                        '<button type="button" class="dn-auth-close" id="dnAccCloseBtn" aria-label="Close account modal">&times;</button>' +
                    '</div>' +

                    '<div class="dn-auth-tabs">' +
                        '<button type="button" class="dn-auth-tab is-active" data-acc-tab="profile">Profile Details</button>' +
                        '<button type="button" class="dn-auth-tab" data-acc-tab="bookings">My Scheduled Tours</button>' +
                    '</div>' +

                    '<div id="dnAccAlert" class="dn-auth-alert" style="display: none;"></div>' +

                    '<!-- PROFILE TAB -->' +
                    '<form id="dnProfileForm" class="dn-auth-form is-active">' +
                        '<div class="dn-acc-stats">' +
                            '<div class="dn-acc-stat"><strong id="dnAccStatSaved">0</strong><span>Saved Homes</span></div>' +
                            '<div class="dn-acc-stat"><strong id="dnAccStatCompare">0 / 3</strong><span>In Compare</span></div>' +
                            '<div class="dn-acc-stat"><strong id="dnAccStatTours">-</strong><span>Scheduled Tours</span></div>' +
                        '</div>' +
                        '<div class="dn-auth-row">' +
                            '<div class="dn-auth-field">' +
                                '<label>Username</label>' +
                                '<input type="text" id="dnProfileUsername" disabled />' +
                            '</div>' +
                            '<div class="dn-auth-field">' +
                                '<label>Email Address</label>' +
                                '<input type="email" id="dnProfileEmail" disabled />' +
                            '</div>' +
                        '</div>' +
                        '<div class="dn-auth-row">' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnProfileFullName">Full Name *</label>' +
                                '<input type="text" id="dnProfileFullName" required />' +
                            '</div>' +
                            '<div class="dn-auth-field">' +
                                '<label for="dnProfilePhone">Mobile Phone</label>' +
                                '<input type="tel" id="dnProfilePhone" placeholder="10-digit mobile" />' +
                            '</div>' +
                        '</div>' +
                        '<div class="dn-auth-field">' +
                            '<label for="dnProfileRole">Account Role</label>' +
                            '<select id="dnProfileRole">' +
                                '<option value="Homebuyer">Homebuyer</option>' +
                                '<option value="Investor">Real Estate Investor</option>' +
                                '<option value="Tenant">Tenant / Renter</option>' +
                            '</select>' +
                        '</div>' +
                        '<div class="dn-acc-actions-row">' +
                            '<button type="submit" class="btn btn--primary btn--md" id="dnSaveProfileBtn">Save Profile</button>' +
                            '<button type="button" class="btn btn--outline btn--md dn-signout-btn" id="dnSignOutBtn">Sign Out</button>' +
                        '</div>' +
                    '</form>' +

                    '<!-- SCHEDULED TOURS TAB -->' +
                    '<div id="dnBookingsPane" class="dn-auth-form">' +
                        '<div id="dnBookingsList" class="dn-bookings-list">' +
                            '<p class="dn-bookings-empty">Loading your scheduled tours...</p>' +
                        '</div>' +
                    '</div>' +
                '</div>';

            document.body.appendChild(accWrap);
            bindAccountModalEvents();
        }
    }

    function setAuthAlert(elId, message, tone) {
        var el = document.getElementById(elId);
        if (!el) return;
        if (!message) {
            el.style.display = 'none';
            el.textContent = '';
            return;
        }
        el.className = 'dn-auth-alert dn-auth-alert--' + (tone || 'error');
        el.textContent = message;
        el.style.display = 'block';
    }

    function switchAuthTab(tabName) {
        var modal = document.getElementById('dreamnestAuthModal');
        if (!modal) return;
        setAuthAlert('dnAuthAlert', '');

        var title = document.getElementById('dnAuthTitle');
        if (title) {
            title.textContent = tabName === 'signup' ? 'Create Your Account' : 'Welcome Back';
        }

        modal.querySelectorAll('[data-auth-tab]').forEach(function (btn) {
            btn.classList.toggle('is-active', btn.getAttribute('data-auth-tab') === tabName);
        });
        var loginForm = document.getElementById('dnLoginForm');
        var signupForm = document.getElementById('dnSignupForm');
        if (loginForm) loginForm.classList.toggle('is-active', tabName === 'login');
        if (signupForm) signupForm.classList.toggle('is-active', tabName === 'signup');
    }

    function openAuthModal(defaultTab) {
        injectAuthAndAccountModals();
        switchAuthTab(defaultTab || 'login');
        var modal = document.getElementById('dreamnestAuthModal');
        if (modal) {
            modal.classList.add('is-open');
            document.body.style.overflow = 'hidden';
        }
    }

    function closeAuthModal() {
        var modal = document.getElementById('dreamnestAuthModal');
        if (modal) {
            modal.classList.remove('is-open');
        }
        document.body.style.overflow = '';
    }

    function bindAuthModalEvents() {
        var modal = document.getElementById('dreamnestAuthModal');
        var closeBtn = document.getElementById('dnAuthCloseBtn');
        if (closeBtn) closeBtn.addEventListener('click', closeAuthModal);
        if (modal) {
            modal.addEventListener('click', function (e) {
                if (e.target === modal) closeAuthModal();
            });
        }

        document.querySelectorAll('[data-auth-tab]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                switchAuthTab(btn.getAttribute('data-auth-tab'));
            });
        });

        var toSignup = document.getElementById('dnSwitchToSignup');
        if (toSignup) {
            toSignup.addEventListener('click', function (e) {
                e.preventDefault();
                switchAuthTab('signup');
            });
        }
        var toLogin = document.getElementById('dnSwitchToLogin');
        if (toLogin) {
            toLogin.addEventListener('click', function (e) {
                e.preventDefault();
                switchAuthTab('login');
            });
        }

        // Show/Hide password buttons
        modal.querySelectorAll('.dn-toggle-pw').forEach(function (btn) {
            btn.addEventListener('click', function () {
                var target = document.getElementById(btn.getAttribute('data-pw-target'));
                if (!target) return;
                target.type = target.type === 'password' ? 'text' : 'password';
            });
        });

        // Escape key closes auth/account modals
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' || e.keyCode === 27) {
                closeAuthModal();
                closeAccountModal();
            }
        });

        // Login form submit
        var loginForm = document.getElementById('dnLoginForm');
        if (loginForm) {
            loginForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                setAuthAlert('dnAuthAlert', '');

                var btn = document.getElementById('dnLoginSubmitBtn');
                var originalText = btn.textContent;
                btn.disabled = true;
                btn.textContent = 'Logging in...';

                try {
                    await signIn({
                        identifier: document.getElementById('dnLoginIdentifier').value,
                        password: document.getElementById('dnLoginPassword').value
                    });
                    loginForm.reset();
                    closeAuthModal();
                    showToast('Welcome back, @' + (currentProfile ? currentProfile.username : 'member') + '!', 'success');
                } catch (err) {
                    setAuthAlert('dnAuthAlert', err.message, 'error');
                } finally {
                    btn.disabled = false;
                    btn.textContent = originalText;
                }
            });
        }

        // Signup form submit
        var signupForm = document.getElementById('dnSignupForm');
        if (signupForm) {
            signupForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                setAuthAlert('dnAuthAlert', '');

                var pw = document.getElementById('dnSignupPassword').value;
                var pw2 = document.getElementById('dnSignupPasswordConfirm').value;
                if (pw !== pw2) {
                    setAuthAlert('dnAuthAlert', 'Passwords do not match. Please re-enter.', 'error');
                    return;
                }

                var btn = document.getElementById('dnSignupSubmitBtn');
                var originalText = btn.textContent;
                btn.disabled = true;
                btn.textContent = 'Creating account...';

                try {
                    var res = await signUp({
                        username: document.getElementById('dnSignupUsername').value,
                        fullName: document.getElementById('dnSignupFullName').value,
                        email: document.getElementById('dnSignupEmail').value,
                        role: document.getElementById('dnSignupRole').value,
                        password: pw
                    });

                    signupForm.reset();
                    if (res.needsConfirmation) {
                        setAuthAlert(
                            'dnAuthAlert',
                            'Account created! Check your email inbox to confirm your account before logging in (or turn off "Confirm email" in Supabase Auth settings for instant login).',
                            'success'
                        );
                    } else {
                        closeAuthModal();
                        showToast('Account created! Welcome, @' + (currentProfile ? currentProfile.username : 'member') + '!', 'success');
                    }
                } catch (err) {
                    setAuthAlert('dnAuthAlert', err.message, 'error');
                } finally {
                    btn.disabled = false;
                    btn.textContent = originalText;
                }
            });
        }
    }

    // --------------------------------------------------------------------------
    // 7. ACCOUNT DASHBOARD MODAL (PROFILE + USER'S TOUR BOOKINGS)
    // --------------------------------------------------------------------------

    async function openAccountModal() {
        if (!currentUser) {
            openAuthModal('login');
            return;
        }
        injectAuthAndAccountModals();
        setAuthAlert('dnAccAlert', '');

        var p = currentProfile || buildFallbackProfile(currentUser);
        document.getElementById('dnAccHandleBadge').textContent = '@' + (p.username || 'member');
        document.getElementById('dnProfileUsername').value = '@' + (p.username || '');
        document.getElementById('dnProfileEmail').value = p.email || currentUser.email || '';
        document.getElementById('dnProfileFullName').value = p.full_name || '';
        document.getElementById('dnProfilePhone').value = p.phone || '';
        document.getElementById('dnProfileRole').value = p.role || 'Homebuyer';

        if (window.StorageState) {
            document.getElementById('dnAccStatSaved').textContent = window.StorageState.getFavorites().length;
            document.getElementById('dnAccStatCompare').textContent = window.StorageState.getCompareList().length + ' / 3';
        }

        switchAccountTab('profile');
        var modal = document.getElementById('dreamnestAccountModal');
        if (modal) {
            modal.classList.add('is-open');
            document.body.style.overflow = 'hidden';
        }

        // Load bookings count and list asynchronously
        loadAndRenderBookings();
    }

    function closeAccountModal() {
        var modal = document.getElementById('dreamnestAccountModal');
        if (modal) {
            modal.classList.remove('is-open');
        }
        document.body.style.overflow = '';
    }

    function switchAccountTab(tabName) {
        var modal = document.getElementById('dreamnestAccountModal');
        if (!modal) return;
        modal.querySelectorAll('[data-acc-tab]').forEach(function (btn) {
            btn.classList.toggle('is-active', btn.getAttribute('data-acc-tab') === tabName);
        });
        var profileForm = document.getElementById('dnProfileForm');
        var bookingsPane = document.getElementById('dnBookingsPane');
        if (profileForm) profileForm.classList.toggle('is-active', tabName === 'profile');
        if (bookingsPane) bookingsPane.classList.toggle('is-active', tabName === 'bookings');
    }

    async function loadAndRenderBookings() {
        var listEl = document.getElementById('dnBookingsList');
        var statEl = document.getElementById('dnAccStatTours');
        if (!listEl) return;

        try {
            var bookings = await getMyBookings();
            if (statEl) statEl.textContent = bookings.length;

            if (bookings.length === 0) {
                listEl.innerHTML =
                    '<div class="dn-bookings-empty">' +
                        '<p>You have not scheduled any property tours while logged in yet.</p>' +
                        '<a href="contact.html" class="btn btn--outline btn--sm">Schedule a Site Visit</a>' +
                    '</div>';
                return;
            }

            listEl.innerHTML = bookings.map(function (b) {
                var isCancelled = b.status === 'Cancelled';
                return '<div class="dn-booking-item">' +
                    '<div class="dn-booking-item__top">' +
                        '<strong>' + escapeHtml(b.property_title || 'Property Walkthrough') + '</strong>' +
                        '<span class="dn-booking-status ' + (isCancelled ? 'is-cancelled' : 'is-confirmed') + '">' + escapeHtml(b.status) + '</span>' +
                    '</div>' +
                    '<div class="dn-booking-item__meta">' +
                        '<span>📅 ' + escapeHtml(b.visit_date) + ' • ' + escapeHtml(b.time_slot || '') + '</span>' +
                        '<span>Ref: <code>' + escapeHtml(b.booking_ref) + '</code></span>' +
                    '</div>' +
                    (!isCancelled
                        ? '<button type="button" class="btn btn--outline btn--sm dn-cancel-booking-btn" data-cancel-booking="' + b.id + '">Cancel Tour</button>'
                        : '') +
                '</div>';
            }).join('');

            listEl.querySelectorAll('[data-cancel-booking]').forEach(function (btn) {
                btn.addEventListener('click', async function () {
                    var id = btn.getAttribute('data-cancel-booking');
                    btn.disabled = true;
                    btn.textContent = 'Cancelling...';
                    try {
                        await cancelBooking(id);
                        showToast('Tour booking cancelled.', 'info');
                        await loadAndRenderBookings();
                    } catch (err) {
                        showToast(err.message, 'error');
                        btn.disabled = false;
                        btn.textContent = 'Cancel Tour';
                    }
                });
            });
        } catch (err) {
            if (statEl) statEl.textContent = '0';
            listEl.innerHTML = '<p class="dn-bookings-empty">' + escapeHtml(err.message) + '</p>';
        }
    }

    function bindAccountModalEvents() {
        var modal = document.getElementById('dreamnestAccountModal');
        var closeBtn = document.getElementById('dnAccCloseBtn');
        if (closeBtn) closeBtn.addEventListener('click', closeAccountModal);
        if (modal) {
            modal.addEventListener('click', function (e) {
                if (e.target === modal) closeAccountModal();
            });
        }

        document.querySelectorAll('[data-acc-tab]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                switchAccountTab(btn.getAttribute('data-acc-tab'));
            });
        });

        var signOutBtn = document.getElementById('dnSignOutBtn');
        if (signOutBtn) signOutBtn.addEventListener('click', signOut);

        var profileForm = document.getElementById('dnProfileForm');
        if (profileForm) {
            profileForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                setAuthAlert('dnAccAlert', '');
                var btn = document.getElementById('dnSaveProfileBtn');
                btn.disabled = true;
                btn.textContent = 'Saving...';

                try {
                    await updateProfile({
                        fullName: document.getElementById('dnProfileFullName').value,
                        phone: document.getElementById('dnProfilePhone').value,
                        role: document.getElementById('dnProfileRole').value
                    });
                    setAuthAlert('dnAccAlert', 'Profile updated successfully.', 'success');
                    showToast('Profile saved!', 'success');
                } catch (err) {
                    setAuthAlert('dnAccAlert', err.message, 'error');
                } finally {
                    btn.disabled = false;
                    btn.textContent = 'Save Profile';
                }
            });
        }
    }

    // --------------------------------------------------------------------------
    // 8. BOOTSTRAP INITIALIZATION
    // --------------------------------------------------------------------------

    async function init() {
        injectAuthAndAccountModals();
        updateNavbarAuthUI();

        var sb = getClient();
        if (!sb) {
            isInitialized = true;
            notifyAuthChanged();
            return;
        }

        try {
            var sessionRes = await sb.auth.getSession();
            var session = sessionRes && sessionRes.data ? sessionRes.data.session : null;
            if (session && session.user) {
                currentUser = session.user;
                await fetchProfile(currentUser);
                await syncSavedFromCloud();
            }
        } catch (err) {
            console.warn('[SupabaseBackend] Session check warning:', err);
        }

        isInitialized = true;
        notifyAuthChanged();

        sb.auth.onAuthStateChange(async function (event, session) {
            if (event === 'SIGNED_IN' && session && session.user) {
                var wasSameUser = currentUser && currentUser.id === session.user.id;
                currentUser = session.user;
                if (!wasSameUser || !currentProfile) {
                    await fetchProfile(currentUser);
                    await syncSavedFromCloud();
                    notifyAuthChanged();
                }
            } else if (event === 'SIGNED_OUT') {
                currentUser = null;
                currentProfile = null;
                notifyAuthChanged();
            }
        });
    }

    // Expose public API
    window.SupabaseBackend = {
        init: init,
        getUser: function () { return currentUser; },
        getProfile: function () { return currentProfile; },
        isAuthenticated: function () { return Boolean(currentUser); },
        onAuthChange: onAuthChange,
        openAuthModal: openAuthModal,
        openAccountModal: openAccountModal,
        signUp: signUp,
        signIn: signIn,
        signOut: signOut,
        syncFavoriteChange: syncFavoriteChange,
        syncCompareChange: syncCompareChange,
        syncClearList: syncClearList,
        getReviews: getReviews,
        submitReview: submitReview,
        submitBooking: submitBooking,
        getMyBookings: getMyBookings
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
