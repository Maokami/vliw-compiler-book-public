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
		allocframe(#16)
	}
	{
		if (p0) r31:30 = dealloc_return(r30):raw
	}
.LBB0_1:
	{
		p0 = cmp.gtu(r3,#1)
		r3 = add(r3,#-1)
		r2 = memw(r1++#4)
		memw(r29+#12) = r2
	}                                       // 4-byte Folded Spill
	{
		loop0(.LBB0_2,r3)
		if (!p0) jump:nt .LBB0_3
		r3 = r0
		r0 = memw(r0+#0)
	}
	.p2align	4
.LBB0_2:                                // %.preheader
                                        // =>This Inner Loop Header: Depth=1
	{
		r5:4 = combine(r3,r2)
		r2 = memw(r29+#12)
	}                                       // 4-byte Folded Reload
	{
		r3 = r5
	}
	{
		r0 += mpyi(r4,r2)
		r2 = memw(r1++#4)
		memw(r3++#4) = r0.new
	}
	{
		nop
		r0 = memw(r3+#0)
	} :endloop0
.LBB0_3:
	{
		r1 = memw(r29+#12)
	}                                       // 4-byte Folded Reload
	{
		r0 += mpyi(r2,r1)
		memw(r3++#4) = r0.new
	}
	{
		r31:30 = dealloc_return(r30):raw
	}
.Lfunc_end0:
	.size	axpy, .Lfunc_end0-axpy
                                        // -- End function
	.ident	"Homebrew clang version 21.1.8"
	.section	".note.GNU-stack","",@progbits
