package com.ak.hardware.sales;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.InetAddress;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(
    name = "AkPrinter",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_CONNECT })
    }
)
public class AkPrinterPlugin extends Plugin {
    private WebView reportPrintWebView;
    private static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private static final int MAX_PRINT_BYTES = 1024 * 1024;
    private static final int USB_PRINT_TIMEOUT_MS = 10000;
    private final Map<Integer, BroadcastReceiver> pendingUsbReceivers = new ConcurrentHashMap<>();

    @PluginMethod
    public void listPairedDevices(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getPermissionState("bluetooth") != PermissionState.GRANTED) {
            requestPermissionForAlias("bluetooth", call, "onBluetoothPermissionForList");
            return;
        }
        listPairedDevicesNow(call);
    }

    @PermissionCallback
    private void onBluetoothPermissionForList(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getPermissionState("bluetooth") != PermissionState.GRANTED) {
            call.reject("Bluetooth ခွင့်ပြုချက် မရရှိပါ။");
            return;
        }
        listPairedDevicesNow(call);
    }

    private void listPairedDevicesNow(PluginCall call) {
        try {
            BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            if (adapter == null) {
                call.reject("ဤဖုန်းတွင် Bluetooth မရှိပါ။");
                return;
            }
            if (!adapter.isEnabled()) {
                call.reject("ဖုန်း Bluetooth ကို အရင်ဖွင့်ပါ။");
                return;
            }
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            JSArray devices = new JSArray();
            if (bonded != null) {
                for (BluetoothDevice device : bonded) {
                    JSObject item = new JSObject();
                    item.put("name", device.getName() == null ? "Bluetooth Printer" : device.getName());
                    item.put("address", device.getAddress());
                    devices.put(item);
                }
            }
            JSObject result = new JSObject();
            result.put("devices", devices);
            call.resolve(result);
        } catch (SecurityException e) {
            call.reject("Bluetooth ခွင့်ပြုချက် မရရှိပါ။");
        } catch (Exception e) {
            call.reject("Bluetooth စက်စာရင်း ဖတ်မရပါ: " + e.getMessage());
        }
    }

    @PluginMethod
    public void printBluetooth(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getPermissionState("bluetooth") != PermissionState.GRANTED) {
            requestPermissionForAlias("bluetooth", call, "onBluetoothPermissionForPrint");
            return;
        }
        printBluetoothNow(call);
    }

    @PermissionCallback
    private void onBluetoothPermissionForPrint(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            getPermissionState("bluetooth") != PermissionState.GRANTED) {
            call.reject("Bluetooth ခွင့်ပြုချက် မရရှိပါ။");
            return;
        }
        printBluetoothNow(call);
    }

    private void printBluetoothNow(final PluginCall call) {
        final String address = call.getString("address", "").trim();
        final byte[] bytes = decodePayload(call);
        if (address.isEmpty() || bytes == null) return;
        new Thread(() -> {
            BluetoothSocket socket = null;
            try {
                BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
                BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
                if (adapter == null || !adapter.isEnabled()) throw new IOException("Bluetooth ပိတ်ထားသည်။");
                BluetoothDevice device = adapter.getRemoteDevice(address);
                // Stop discovery only when Android has the runtime scan permission; Android 12+ can print using CONNECT alone.
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                    getContext().checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    adapter.cancelDiscovery();
                }
                try {
                    socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                } catch (IOException secureError) {
                    if (socket != null) try { socket.close(); } catch (IOException ignored) {}
                    socket = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID);
                    socket.connect();
                }
                OutputStream output = socket.getOutputStream();
                // Bounded, flushed writes avoid overflowing small Bluetooth ESC/POS buffers.
                final int chunkSize = 1024;
                for (int offset = 0; offset < bytes.length; offset += chunkSize) {
                    int count = Math.min(chunkSize, bytes.length - offset);
                    output.write(bytes, offset, count);
                    output.flush();
                    try { Thread.sleep(4); }
                    catch (InterruptedException interrupted) {
                        Thread.currentThread().interrupt();
                        throw new IOException("Bluetooth Print ကို ရပ်လိုက်သည်။", interrupted);
                    }
                }
                try { Thread.sleep(250); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("bytesSent", bytes.length);
                call.resolve(result);
            } catch (SecurityException e) {
                call.reject("Bluetooth ခွင့်ပြုချက် မရရှိပါ။");
            } catch (Exception e) {
                call.reject("Bluetooth Printer သို့ ပို့မရပါ: " + e.getMessage());
            } finally {
                if (socket != null) try { socket.close(); } catch (IOException ignored) {}
            }
        }).start();
    }

    @PluginMethod
    public void printWifi(PluginCall call) {
        final String host = call.getString("host", "").trim();
        final Integer requestedPort = call.getInt("port");
        final int port = requestedPort == null ? 9100 : requestedPort;
        final byte[] bytes = decodePayload(call);
        if (bytes == null) return;
        if (host.isEmpty() || port < 1 || port > 65535) {
            call.reject("Wi-Fi Printer IP နှင့် Port မမှန်ပါ။");
            return;
        }
        new Thread(() -> {
            try {
                InetAddress address = InetAddress.getByName(host);
                if (!(address.isSiteLocalAddress() || address.isLinkLocalAddress()) ||
                    address.isLoopbackAddress() || address.isMulticastAddress()) {
                    throw new IOException("Printer ကို Local Network IP ဖြင့်သာ ချိတ်နိုင်သည်။");
                }
                try (Socket socket = new Socket()) {
                    socket.connect(new InetSocketAddress(address, port), 5000);
                    socket.setSoTimeout(5000);
                    OutputStream output = socket.getOutputStream();
                    // Stream in bounded blocks to avoid a single large write on small printer buffers.
                    final int chunkSize = 8192;
                    for (int offset = 0; offset < bytes.length; offset += chunkSize) {
                        int count = Math.min(chunkSize, bytes.length - offset);
                        output.write(bytes, offset, count);
                    }
                    output.flush();
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("bytesSent", bytes.length);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Wi-Fi Printer သို့ ပို့မရပါ: " + e.getMessage());
            }
        }).start();
    }


    // USB OTG support for Android-host USB thermal receipt printers using a
    // standard USB bulk OUT endpoint (the common USB ESC/POS transport).
    @PluginMethod
    public void listUsbDevices(PluginCall call) {
        try {
            UsbManager manager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            if (manager == null) throw new IOException("Android USB Host Service မရရှိပါ။");
            HashMap<String, UsbDevice> attached = manager.getDeviceList();
            JSArray devices = new JSArray();
            for (UsbDevice device : attached.values()) {
                UsbInterface iface = findUsbPrinterInterface(device);
                if (iface == null) continue;
                JSObject item = new JSObject();
                item.put("deviceName", device.getDeviceName());
                item.put("deviceId", device.getDeviceId());
                item.put("vendorId", device.getVendorId());
                item.put("productId", device.getProductId());
                item.put("manufacturer", Build.VERSION.SDK_INT >= 21 ? safeUsbName(device.getManufacturerName()) : "");
                item.put("product", Build.VERSION.SDK_INT >= 21 ? safeUsbName(device.getProductName()) : "");
                item.put("interfaceId", iface.getId());
                item.put("name", usbDisplayName(device));
                devices.put(item);
            }
            JSObject result = new JSObject();
            result.put("devices", devices);
            result.put("transport", "usb-otg-bulk");
            call.resolve(result);
        } catch (Exception e) {
            call.reject("USB Printer စာရင်းဖတ်မရပါ: " + e.getMessage());
        }
    }

    private String safeUsbName(String value) {
        return value == null ? "" : value.trim();
    }

    private String usbDisplayName(UsbDevice device) {
        String manufacturer = Build.VERSION.SDK_INT >= 21 ? safeUsbName(device.getManufacturerName()) : "";
        String product = Build.VERSION.SDK_INT >= 21 ? safeUsbName(device.getProductName()) : "";
        String label = (manufacturer + " " + product).trim();
        if (label.isEmpty()) label = "USB ESC/POS Printer";
        return label + " · VID " + device.getVendorId() + " / PID " + device.getProductId();
    }

    private UsbInterface findUsbPrinterInterface(UsbDevice device) {
        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface candidate = device.getInterface(i);
            for (int j = 0; j < candidate.getEndpointCount(); j++) {
                UsbEndpoint endpoint = candidate.getEndpoint(j);
                if (endpoint.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK &&
                    endpoint.getDirection() == UsbConstants.USB_DIR_OUT) {
                    return candidate;
                }
            }
        }
        return null;
    }

    private UsbEndpoint findUsbBulkOut(UsbInterface iface) {
        for (int i = 0; i < iface.getEndpointCount(); i++) {
            UsbEndpoint endpoint = iface.getEndpoint(i);
            if (endpoint.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK &&
                endpoint.getDirection() == UsbConstants.USB_DIR_OUT) return endpoint;
        }
        return null;
    }

    private UsbDevice findUsbDevice(UsbManager manager, PluginCall call) {
        String requestedName = call.getString("deviceName", "").trim();
        Integer vendorId = call.getInt("vendorId");
        Integer productId = call.getInt("productId");
        HashMap<String, UsbDevice> attached = manager.getDeviceList();
        if (!requestedName.isEmpty()) {
            UsbDevice exact = attached.get(requestedName);
            if (exact != null) return exact;
        }
        if (vendorId != null && productId != null) {
            for (UsbDevice device : attached.values()) {
                if (device.getVendorId() == vendorId && device.getProductId() == productId) return device;
            }
        }
        return null;
    }

    @PluginMethod
    public void printUsb(PluginCall call) {
        final byte[] bytes = decodePayload(call);
        if (bytes == null) return;
        try {
            UsbManager manager = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            if (manager == null) throw new IOException("Android USB Host Service မရရှိပါ။");
            final UsbDevice device = findUsbDevice(manager, call);
            if (device == null) throw new IOException("USB Printer ကို မတွေ့ပါ။ OTG ကြိုးနှင့် Printer power ကို စစ်ပါ။");
            if (findUsbPrinterInterface(device) == null) {
                throw new IOException("ဤ USB စက်တွင် ESC/POS bulk OUT interface မတွေ့ပါ။");
            }
            if (manager.hasPermission(device)) {
                sendUsbBytes(manager, device, bytes, call);
                return;
            }
            requestUsbPermission(manager, device, bytes, call);
        } catch (Exception e) {
            call.reject("USB Printer သို့ ပို့မရပါ: " + e.getMessage());
        }
    }

    private void requestUsbPermission(UsbManager manager, UsbDevice device, byte[] bytes, PluginCall call) {
        final String action = getContext().getPackageName() + ".AK_USB_PRINTER_PERMISSION";
        final int requestCode = 40000 + device.getDeviceId();
        if (pendingUsbReceivers.containsKey(requestCode)) {
            call.reject("ဤ USB Printer အတွက် ခွင့်ပြုချက်တောင်းခံမှု တစ်ခု လုပ်ဆောင်နေသည်။");
            return;
        }
        final BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!action.equals(intent.getAction())) return;
                try { context.unregisterReceiver(this); } catch (Exception ignored) {}
                pendingUsbReceivers.remove(requestCode);
                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                if (!granted || !manager.hasPermission(device)) {
                    call.reject("USB Printer ခွင့်ပြုချက်ကို ငြင်းပယ်ထားသည်။");
                    return;
                }
                sendUsbBytes(manager, device, bytes, call);
            }
        };
        try {
            IntentFilter filter = new IntentFilter(action);
            if (Build.VERSION.SDK_INT >= 33) {
                getContext().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                getContext().registerReceiver(receiver, filter);
            }
            pendingUsbReceivers.put(requestCode, receiver);
            Intent permissionIntent = new Intent(action).setPackage(getContext().getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            PendingIntent pendingIntent = PendingIntent.getBroadcast(getContext(), requestCode, permissionIntent, flags);
            manager.requestPermission(device, pendingIntent);
        } catch (Exception e) {
            pendingUsbReceivers.remove(requestCode);
            try { getContext().unregisterReceiver(receiver); } catch (Exception ignored) {}
            call.reject("USB ခွင့်ပြုချက်တောင်းမရပါ: " + e.getMessage());
        }
    }

    private void sendUsbBytes(UsbManager manager, UsbDevice device, byte[] bytes, PluginCall call) {
        new Thread(() -> {
            UsbDeviceConnection connection = null;
            UsbInterface iface = null;
            try {
                iface = findUsbPrinterInterface(device);
                UsbEndpoint endpoint = iface == null ? null : findUsbBulkOut(iface);
                if (endpoint == null) throw new IOException("USB bulk OUT endpoint မတွေ့ပါ။");
                connection = manager.openDevice(device);
                if (connection == null) throw new IOException("USB Device ကို ဖွင့်မရပါ။ OTG/Permission ကို စစ်ပါ။");
                if (!connection.claimInterface(iface, true)) throw new IOException("USB Printer Interface ကို အသုံးပြုခွင့်မရပါ။");
                int offset = 0;
                final int chunkSize = 16384;
                while (offset < bytes.length) {
                    int count = Math.min(chunkSize, bytes.length - offset);
                    int sent = connection.bulkTransfer(endpoint, bytes, offset, count, USB_PRINT_TIMEOUT_MS);
                    if (sent <= 0) throw new IOException("USB Printer သို့ Data မပို့နိုင်ပါ။ " + offset + " / " + bytes.length + " bytes");
                    offset += sent;
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("transport", "usb-otg");
                result.put("bytesSent", offset);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("USB Printer သို့ Print Data ပို့မရပါ: " + e.getMessage());
            } finally {
                if (connection != null) {
                    if (iface != null) {
                        try { connection.releaseInterface(iface); } catch (Exception ignored) {}
                    }
                    connection.close();
                }
            }
        }).start();
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String value = call.getString("url", "");
        try {
            Uri uri = Uri.parse(value == null ? "" : value);
            if (!"https".equalsIgnoreCase(uri.getScheme()) ||
                !"github.com".equalsIgnoreCase(uri.getHost())) {
                call.reject("HTTPS GitHub download link သာ ဖွင့်ခွင့်ရှိသည်။");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(intent);
                    call.resolve();
                } catch (Exception e) {
                    call.reject("Download Browser ဖွင့်မရပါ: " + e.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("Download link မမှန်ပါ: " + e.getMessage());
        }
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String body = call.getString("text", "");
        String title = call.getString("title", "AK Sale");
        if (body == null || body.trim().isEmpty()) {
            call.reject("မျှဝေရန် စာသားမရှိပါ။");
            return;
        }
        Intent sendIntent = new Intent(Intent.ACTION_SEND);
        sendIntent.setType("text/plain");
        sendIntent.putExtra(Intent.EXTRA_TEXT, body);
        sendIntent.putExtra(Intent.EXTRA_SUBJECT, title == null ? "AK Sale" : title);
        Intent chooser = Intent.createChooser(sendIntent, "Viber / အခြား App သို့ မျှဝေရန်");
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(chooser);
                call.resolve();
            } catch (Exception e) {
                call.reject("မျှဝေမရပါ: " + e.getMessage());
            }
        });
    }

@PluginMethod
    public void shareReceiptImage(PluginCall call) {
        String encoded = call.getString("data", "");
        String requestedName = call.getString("fileName", "AK-Receipt.png");
        String shareText = call.getString("text", "");
        if (encoded.isEmpty()) {
            call.reject("ဘောင်ချာပုံ Data မရှိပါ။");
            return;
        }
        final byte[] image;
        try {
            image = Base64.decode(encoded, Base64.DEFAULT);
            if (image.length == 0 || image.length > 5 * 1024 * 1024) {
                call.reject("ဘောင်ချာပုံ အရွယ်အစား မမှန်ပါ။ 5MB အောက်ထားပါ။");
                return;
            }
        } catch (IllegalArgumentException e) {
            call.reject("ဘောင်ချာပုံ Base64 မမှန်ပါ။");
            return;
        }

        String safeName = requestedName.replaceAll("[^A-Za-z0-9._-]", "_");
        if (!safeName.toLowerCase().endsWith(".png")) safeName += ".png";
        final String finalName = safeName;
        try {
            File directory = new File(getContext().getCacheDir(), "ak-receipt-share");
            if (!directory.exists() && !directory.mkdirs()) {
                throw new IOException("ယာယီပုံသိမ်းရန် Folder မဖန်တီးနိုင်ပါ။");
            }
            File imageFile = new File(directory, finalName);
            try (FileOutputStream output = new FileOutputStream(imageFile)) {
                output.write(image);
                output.flush();
            }
            Uri imageUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                imageFile
            );
            Intent sendIntent = new Intent(Intent.ACTION_SEND);
            sendIntent.setType("image/png");
            String shareTitle = call.getString("title", "AK Sale");
            sendIntent.putExtra(Intent.EXTRA_STREAM, imageUri);
            if (shareText != null && !shareText.trim().isEmpty()) {
                sendIntent.putExtra(Intent.EXTRA_TEXT, shareText);
                sendIntent.putExtra(Intent.EXTRA_SUBJECT, shareTitle == null ? "AK Sale" : shareTitle);
            }
            sendIntent.setClipData(ClipData.newUri(
                getContext().getContentResolver(),
                "AK Sale receipt image",
                imageUri
            ));
            sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    String chooserTitle = call.getString("chooserTitle", "ပုံနှင့်စာသားကို Viber / အခြား App သို့ မျှဝေရန်");
                    Intent chooser = Intent.createChooser(sendIntent, chooserTitle);
                    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(chooser);
                    JSObject result = new JSObject();
                    result.put("ok", true);
                    result.put("fileName", finalName);
                    call.resolve(result);
                } catch (Exception e) {
                    call.reject("Share Menu ဖွင့်မရပါ: " + e.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("ဘောင်ချာပုံ ပြင်ဆင်မရပါ: " + e.getMessage());
        }
    }

    private byte[] decodePayload(PluginCall call) {
        String encoded = call.getString("data", "");
        if (encoded.isEmpty()) {
            call.reject("Print data မရှိပါ။");
            return null;
        }
        try {
            byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
            if (bytes.length == 0 || bytes.length > MAX_PRINT_BYTES) {
                call.reject("Print data အရွယ်အစား မမှန်ပါ။ 1MB အောက်ထားပါ။");
                return null;
            }
            return bytes;
        } catch (IllegalArgumentException e) {
            call.reject("Print data Base64 မမှန်ပါ။");
            return null;
        }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String encoded = call.getString("data", "");
        String requestedName = call.getString("fileName", "AK-Sale-Export.xls");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        String title = call.getString("title", "AK Sale ဖိုင်မျှဝေရန်");
        final byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.DEFAULT);
            if (bytes.length == 0 || bytes.length > 20 * 1024 * 1024) {
                call.reject("ဖိုင်အရွယ်အစား မမှန်ပါ။ 20MB အောက်ထားပါ။");
                return;
            }
        } catch (IllegalArgumentException e) {
            call.reject("ဖိုင် Data မမှန်ပါ။");
            return;
        }
        String safeName = requestedName.replaceAll("[^A-Za-z0-9._-]", "_");
        if (safeName.isEmpty()) safeName = "AK-Sale-Export.xls";
        final String outputName = safeName;
        try {
            File directory = new File(getContext().getCacheDir(), "ak-file-share");
            if (!directory.exists() && !directory.mkdirs()) throw new IOException("ဖိုင်သိမ်းရန် Folder မဖန်တီးနိုင်ပါ။");
            File file = new File(directory, outputName);
            try (FileOutputStream output = new FileOutputStream(file)) {
                output.write(bytes);
                output.flush();
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newUri(getContext().getContentResolver(), outputName, uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    Intent chooser = Intent.createChooser(send, title == null ? "AK Sale ဖိုင်မျှဝေရန်" : title);
                    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    getActivity().startActivity(chooser);
                    JSObject result = new JSObject();
                    result.put("ok", true);
                    result.put("fileName", outputName);
                    call.resolve(result);
                } catch (Exception e) {
                    call.reject("ဖိုင်မျှဝေမရပါ: " + e.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("ဖိုင်ပြင်ဆင်မရပါ: " + e.getMessage());
        }
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String html = call.getString("html", "");
        String title = call.getString("title", "AK Sale စာရင်း");
        Integer requestedWidthMm = call.getInt("paperWidthMm");
        Integer requestedHeightMm = call.getInt("paperHeightMm");
        boolean landscape = call.getBoolean("landscape", false);
        if (html == null || html.trim().isEmpty()) {
            call.reject("ပုံနှိပ်ရန် စာရင်းမရှိပါ။");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                PrintManager manager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                if (manager == null) throw new IOException("Android Print Service မရရှိပါ။");
                WebView webView = new WebView(getContext());
                reportPrintWebView = webView;
                webView.getSettings().setJavaScriptEnabled(true);
                webView.setWebViewClient(new WebViewClient() {
                    @Override
                    public void onPageFinished(WebView view, String url) {
                        try {
                            String jobName = title == null || title.trim().isEmpty() ? "AK Sale Report" : title;
                            int widthMm = requestedWidthMm == null ? 210 : Math.max(30, Math.min(300, requestedWidthMm));
                            int heightMm = requestedHeightMm == null ? 297 : Math.max(50, Math.min(1000, requestedHeightMm));
                            if (landscape) { int swap = widthMm; widthMm = heightMm; heightMm = swap; }
                            PrintAttributes.MediaSize mediaSize;
                            if (widthMm == 210 && heightMm == 297) {
                                mediaSize = PrintAttributes.MediaSize.ISO_A4;
                            } else if (widthMm == 148 && heightMm == 210) {
                                mediaSize = PrintAttributes.MediaSize.ISO_A5;
                            } else {
                                int widthMils = Math.round(widthMm * 1000f / 25.4f);
                                int heightMils = Math.round(heightMm * 1000f / 25.4f);
                                mediaSize = new PrintAttributes.MediaSize("ak_sale_custom", "AK Sale " + widthMm + " x " + heightMm + " mm", widthMils, heightMils);
                            }
                            PrintAttributes attributes = new PrintAttributes.Builder()
                                .setMediaSize(mediaSize)
                                .setResolution(new PrintAttributes.Resolution("ak_sale", "AK Sale", 300, 300))
                                .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                .build();
                            manager.print(jobName, view.createPrintDocumentAdapter(jobName), attributes);
                            call.resolve();
                        } catch (Exception e) {
                            call.reject("Print စတင်မရပါ: " + e.getMessage());
                        }
                    }
                });
                webView.loadDataWithBaseURL("https://localhost/", html, "text/html", "UTF-8", null);
            } catch (Exception e) {
                call.reject("Android Print ဖွင့်မရပါ: " + e.getMessage());
            }
        });
    }
}
