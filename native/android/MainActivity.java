package com.ak.hardware.sales;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(AkPrinterPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
