	.attribute	4, 60	// Tag_arch
	.attribute	10, 1	// Tag_cabac
	.file	"axpy.c"
	.text
	.globl	axpy                            // -- Begin function axpy
	.p2align	4
	.type	axpy,@function
axpy:                                   // @axpy
// %bb.0:
	{
		p0 = cmp.eq(r3,#0)
		if (p0.new) jumpr:nt r31
	}
.LBB0_1:                                // %.preheader
	{
		r5 = add(r3,#-1)
		p0 = cmp.gtu(r3,#1)
		r4 = memw(r1++#4)
		r3 = memw(r0+#0)
	}
	{
		loop0(.LBB0_2,r5)
		if (!p0) jump:nt .LBB0_3
	}
	.p2align	4
.LBB0_2:                                // %.preheader
                                        // =>This Inner Loop Header: Depth=1
	{
		r3 += mpyi(r4,r2)
		r4 = memw(r1++#4)
		memw(r0++#4) = r3.new
	}
	{
		nop
		r3 = memw(r0+#0)
	} :endloop0
.LBB0_3:
	{
		r3 += mpyi(r4,r2)
		jumpr r31
		memw(r0++#4) = r3.new
	}
.Lfunc_end0:
	.size	axpy, .Lfunc_end0-axpy
                                        // -- End function
	.ident	"Homebrew clang version 21.1.8"
	.section	".note.GNU-stack","",@progbits
